import React, { useState, useMemo, useEffect } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { ExamPaper } from '../../types/accounting';
import { documentsApi } from '../../services/documentsApi';
import { TransactionDetailDrawer } from '../../transaction-interaction';
import {
  mapApiPreviewToModel,
  mapExamBatchToPreviewModel,
  mapLocalInvoiceToPreviewModel,
} from '../../types/documents';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { appDialog } from '../../design-system';
import { printWorkspaceWithVerifiedQr } from '../../pdf/verifiedPrint';
import { useBackendDocumentPreview } from '../../hooks/useBackendDocumentPreview';
import { AdvancedActionsMenu } from '../actions/AdvancedActionsMenu';
import { SendDocumentModal } from '../modals/SendDocumentModal';
import { CustomerBranchSelect, useCustomerBranches, withBranchNote } from '../common/CustomerBranchSelect';
import { PageShell, PageHeader, MetricTile, ModalShell, ModalHeader, ModalBody, MobileRecordCard } from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { RecordNumberLink } from '../common/RecordNumberLink';
import {
  OPEN_EXAM_EVENT,
  consumePendingExamTarget,
  openInvoiceRecord,
  type GenericRecordOpenTarget,
} from '../../services/recordNavigation';
import { resolveActions } from '../../actions/evaluateActions';
import type { ActionEligibilityContext, AdvancedActionDefinition } from '../../actions/types';
import {
  ArrowLeft,
  BookOpen,
  ChevronRight,
  Plus,
  Search,
  Send,
  Printer,
  CheckCircle2,
  Clock,
  FileText,
  X,
  Trash2,
  Copy,
  Layers,
  AlertCircle,
  TrendingUp,
  Eye,
  Truck,
  History,
  RotateCcw,
  Ban,
  ShieldCheck,
  Package,
  Sparkles,
  Download,
  Upload,
  Loader2,
} from 'lucide-react';
import { excelApi } from '../../services/excelApi';
import { ExcelImportModal } from '../modals/ExcelImportModal';
const DEFAULT_CLASS_PACK_SUBJECT = 'All Subjects (Class Pack)';

interface DraftBatchRow {
  className: string;
  learnersCount: number;
  pricePerLearner: number;
  sheetsPerLearner: number;
  printedPagesPerLearner: number;
  bindingType: ExamPaper['bindingType'];
}

export const ExaminationView: React.FC = () => {
  const {
    companyProfile,
    customers,
    inventoryItems,
    examPapers,
    printingContracts,
    addExamPapersBatch,
    updateExamPaper,
    editExamPaper,
    updateExamPaperStatus,
    deliverExamPaper,
    deleteExamPaper,
    cancelExamPaper,
    reprintExamPaper,
    getExamPaperEvents,
    getExamReconciliation,
    completeExamClassProduction,
    createConsolidatedSchoolInvoice,
    linkExamPapersInvoice,
    getRawUsageUnitCost,
    getInvoiceById,
    openDocumentPreview,
    setCurrentView,
    triggerShortcutNotice,
    showTransactionSuccess,
  } = useAccounting();
  const openDocumentPreviewFor = useBackendDocumentPreview();
  const { activeCompany, hasPermission, authenticated, permissions } = useAuth();
  const canReadCosts = hasPermission('exams:view_confidential');
  const canCreateExam = hasPermission('exams:create');
  const canCompleteProduction = hasPermission('exams:produce') && hasPermission('exams:qc');
  const [importExcelOpen, setImportExcelOpen] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);

  const handleExportExcel = async () => {
    setExportingExcel(true);
    try {
      await excelApi.exportEntity('exams');
      triggerShortcutNotice('Exported examination schedules to Excel (.xlsx).', 'success');
    } catch (err) {
      triggerShortcutNotice(
        err instanceof Error ? err.message : 'Failed to export examinations to Excel.',
        'error'
      );
    } finally {
      setExportingExcel(false);
    }
  };

  const currency = companyProfile.currency || 'K';
  const currencySymbol = getCurrencySymbol(currency);
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200;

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

  // Server createExamBatch requires printingItemId (when provided) to reference
  // an active `printing_service` item; `printed_product` items are rejected with 400.
  const printServiceItems = useMemo(
    () => inventoryItems.filter(i => i.type === 'printing_service'),
    [inventoryItems]
  );

  // Filters & selection
  const [selectedSchoolFilter, setSelectedSchoolFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPaperIds, setSelectedPaperIds] = useState<string[]>([]);
  const [highlightedPaperId, setHighlightedPaperId] = useState<string | null>(null);
  const [detailPaper, setDetailPaper] = useState<ExamPaper | null>(null);
  // Selecting a class summary opens its own subject-paper production queue.
  // Keep only the stable group key in state; the authoritative papers continue
  // to come from the current server-backed examination data.
  const [selectedSchoolBatchKey, setSelectedSchoolBatchKey] = useState<string | null>(null);
  const [selectedClassQueueKey, setSelectedClassQueueKey] = useState<string | null>(null);
  const [sendBatchOpen, setSendBatchOpen] = useState(false);

  const applyExamTarget = React.useCallback(
    (target: GenericRecordOpenTarget) => {
      const match = examPapers.find((p) => {
        if (target.recordId && (String(p.id) === String(target.recordId) || Number(p.backendId) === target.recordId)) return true;
        if (target.recordNumber && p.jobNumber.toLowerCase() === target.recordNumber.toLowerCase()) return true;
        return false;
      });
      if (!match) return;
      setSelectedSchoolFilter('all');
      setStatusFilter('all');
      setSearchQuery('');
      setSelectedClassQueueKey(null);
      setHighlightedPaperId(String(match.id));
      window.setTimeout(() => {
        const el = document.querySelector(`tr[data-record-id="exam-${match.id}"]`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 80);
    },
    [examPapers]
  );

  useEffect(() => {
    const pending = consumePendingExamTarget();
    if (pending) applyExamTarget(pending);
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<GenericRecordOpenTarget>).detail;
      if (detail) applyExamTarget(detail);
    };
    window.addEventListener(OPEN_EXAM_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EXAM_EVENT, onOpen);
  }, [applyExamTarget]);

  // Batch / New Exam Job Modal state
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [batchSubmissionId, setBatchSubmissionId] = useState(
    () => `exam-sub-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  const [schoolCustomerId, setSchoolCustomerId] = useState(
    customers.find(c => c.customerType === 'school')?.id || customers[0]?.id || ''
  );
  const {
    branches: examCustomerBranches,
    branchId: examBranchId,
    setBranchId: setExamBranchId,
    selectedBranch: selectedExamBranch,
    loading: examBranchesLoading,
  } = useCustomerBranches(isAddModalOpen ? schoolCustomerId : '');
  useEffect(() => {
    if (!schoolCustomerId || schoolCustomerId === 'all') {
      const first = customers.find(c => c.customerType === 'school')?.id || customers[0]?.id;
      if (first) setSchoolCustomerId(String(first));
    }
  }, [customers, schoolCustomerId]);
  const [assessmentName, setAssessmentName] = useState('Term 2 End-of-Term Examinations');
  const [paperSize, setPaperSize] = useState<ExamPaper['paperSize']>('A4');
  const [printSide, setPrintSide] = useState<ExamPaper['printSide']>('Duplex');
  const [printingItemId, setPrintingItemId] = useState(printServiceItems[0]?.id || '');
  const [rawPaperItemId, setRawPaperItemId] = useState(defaultPaperId);
  const [rawTonerItemId, setRawTonerItemId] = useState(defaultTonerId);
  const [productionDate, setProductionDate] = useState(new Date().toISOString().split('T')[0]);
  const [notes, setNotes] = useState('');
  const [batchSubmitError, setBatchSubmitError] = useState<string | null>(null);
  const [batchSubmitting, setBatchSubmitting] = useState(false);

  useEffect(() => {
    if (printServiceItems.length === 0) {
      if (printingItemId) setPrintingItemId('');
      return;
    }
    if (!printServiceItems.some(i => i.id === printingItemId)) {
      setPrintingItemId(printServiceItems[0].id);
    }
  }, [printServiceItems, printingItemId]);

  useEffect(() => {
    if ((!rawPaperItemId || !rawMaterials.some(r => r.id === rawPaperItemId)) && defaultPaperId) {
      setRawPaperItemId(defaultPaperId);
    }
    if ((!rawTonerItemId || !rawMaterials.some(r => r.id === rawTonerItemId)) && defaultTonerId) {
      setRawTonerItemId(defaultTonerId);
    }
  }, [rawMaterials, defaultPaperId, defaultTonerId, rawPaperItemId, rawTonerItemId]);
  const [batchRows, setBatchRows] = useState<DraftBatchRow[]>([
    {
      className: 'Form 1',
      learnersCount: 180,
      pricePerLearner: 12.0,
      sheetsPerLearner: 12,
      printedPagesPerLearner: 22,
      bindingType: 'Stapled',
    },
    {
      className: 'Form 2',
      learnersCount: 160,
      pricePerLearner: 12.0,
      sheetsPerLearner: 14,
      printedPagesPerLearner: 26,
      bindingType: 'Stapled',
    },
  ]);

  // Production timeline, cancellation, reprint and reconciliation modals
  const [timelinePaper, setTimelinePaper] = useState<ExamPaper | null>(null);
  const [timelineEvents, setTimelineEvents] = useState<any[]>([]);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<ExamPaper | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [reprintTarget, setReprintTarget] = useState<ExamPaper | null>(null);
  const [reprintReason, setReprintReason] = useState('');
  const [reprintCopies, setReprintCopies] = useState(0);
  const [examActionBusy, setExamActionBusy] = useState(false);
  const [reconciliation, setReconciliation] = useState<any>(null);
  const [reconciliationOpen, setReconciliationOpen] = useState(false);

  // Complete Class Production modal state (exact printed pages, sheets & wastage per class)
  const [completeTargetClassKey, setCompleteTargetClassKey] = useState<string | null>(null);
  const [completePagesPerLearner, setCompletePagesPerLearner] = useState('');
  const [completeSheetsPerLearner, setCompleteSheetsPerLearner] = useState('');
  const [completeWasteSheets, setCompleteWasteSheets] = useState('0');
  const [completeWastePages, setCompleteWastePages] = useState('0');
  const [completeNotes, setCompleteNotes] = useState('');
  const [completeSubmitting, setCompleteSubmitting] = useState(false);
  const [completeError, setCompleteError] = useState<string | null>(null);

  // Consolidated Invoice Confirmation Modal
  const [isInvoiceReviewOpen, setIsInvoiceReviewOpen] = useState(false);
  const [invoiceIncludeTax, setInvoiceIncludeTax] = useState(false);
  const [selectedContractId, setSelectedContractId] = useState('');
  const [selectedAssessmentNumber, setSelectedAssessmentNumber] = useState<number | ''>('');
  const [invoiceNotes, setInvoiceNotes] = useState('');
  // Invoice modal UI-only state (design pass; does not alter the submitted payload)
  const [invDiscount, setInvDiscount] = useState('');
  const [invCharge, setInvCharge] = useState('');
  const [invDiscountMode, setInvDiscountMode] = useState<'K' | '%'>('K');
  const [invAiPrompt, setInvAiPrompt] = useState('');

  // Filtering logic
  const filteredPapers = useMemo(() => {
    return examPapers.filter(paper => {
      if (selectedSchoolFilter !== 'all' && paper.schoolCustomerId !== selectedSchoolFilter) {
        return false;
      }
      if (statusFilter !== 'all' && paper.status !== statusFilter) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const schoolName =
          customers.find(c => c.id === paper.schoolCustomerId)?.companyName.toLowerCase() || '';
        return (
          paper.jobNumber.toLowerCase().includes(q) ||
          paper.className.toLowerCase().includes(q) ||
          paper.subjectName.toLowerCase().includes(q) ||
          paper.assessmentName.toLowerCase().includes(q) ||
          schoolName.includes(q)
        );
      }
      return true;
    });
  }, [examPapers, selectedSchoolFilter, statusFilter, searchQuery, customers]);

  // Class-level Summary Grouping (Pricing is PER LEARNER in each class, NOT per subject!)
  const classSummaries = useMemo(() => {
    const PENDING_PROD = new Set(['queued', 'reserved', 'printing', 'qc_hold']);
    const DONE_PROD = new Set(['completed', 'qc_passed', 'packed', 'dispatched', 'delivered', 'invoiced']);
    const groups = new Map<
      string,
      {
        key: string;
        batchId?: number;
        schoolCustomerId: string;
        schoolName: string;
        assessmentName: string;
        className: string;
        learnersCount: number;
        pricePerLearner: number;
        classRevenue: number;
        totalPages: number;
        estPackPages: number;
        estSheetsPerLearner: number;
        totalSheets: number;
        totalImpressions: number;
        totalPaperCost: number;
        totalTonerCost: number;
        totalMaterialCost: number;
        realProfit: number;
        papers: ExamPaper[];
        allInvoiced: boolean;
        allCompleted: boolean;
        hasPendingProduction: boolean;
        actualPagesPerLearner?: number | null;
        actualSheetsPerLearner?: number | null;
        totalWasteSheets: number;
        totalWastePages: number;
      }
    >();

    filteredPapers.forEach(p => {
      const key = `${p.schoolCustomerId}__${p.assessmentName}__${p.className}`;
      const div = p.printSide === 'Duplex' ? 2 : 1;
      const paperSheetsPerLearner =
        p.sheetsPerLearner && p.sheetsPerLearner > 0
          ? p.sheetsPerLearner
          : Math.ceil((p.pages || 1) / div);
      const paperPackPages = (p.pages || 0) * (p.learnersCount || 0);
      const isCancelledOrReprint = p.status === 'cancelled' || p.status === 'reprinted';
      const existing = groups.get(key);
      if (!existing) {
        const schoolName =
          customers.find(c => c.id === p.schoolCustomerId)?.companyName || 'School';
        const classRev = p.learnersCount * p.pricePerLearner;
        groups.set(key, {
          key,
          batchId: p.batchId,
          schoolCustomerId: p.schoolCustomerId,
          schoolName,
          assessmentName: p.assessmentName,
          className: p.className,
          learnersCount: p.learnersCount,
          pricePerLearner: p.pricePerLearner,
          classRevenue: classRev,
          totalPages: p.pages,
          estPackPages: paperPackPages,
          estSheetsPerLearner: paperSheetsPerLearner,
          totalSheets: p.sheetsUsed,
          totalImpressions: p.impressionsUsed,
          totalPaperCost: p.paperCost,
          totalTonerCost: p.tonerCost,
          totalMaterialCost: p.materialCost,
          realProfit: classRev - p.materialCost,
          papers: [p],
          allInvoiced: p.status === 'invoiced',
          allCompleted: !isCancelledOrReprint && DONE_PROD.has(p.status),
          hasPendingProduction: !isCancelledOrReprint && PENDING_PROD.has(p.status),
          actualPagesPerLearner: !isCancelledOrReprint ? (p.actualPagesPerLearner ?? null) : null,
          actualSheetsPerLearner: !isCancelledOrReprint ? (p.actualSheetsPerLearner ?? null) : null,
          totalWasteSheets: Number(p.wasteSheets || 0),
          totalWastePages: Number(p.wastePages || 0),
        });
      } else {
        if (!existing.batchId && p.batchId) existing.batchId = p.batchId;
        existing.totalPages += p.pages;
        existing.estPackPages += paperPackPages;
        existing.estSheetsPerLearner += paperSheetsPerLearner;
        existing.totalSheets += p.sheetsUsed;
        existing.totalImpressions += p.impressionsUsed;
        existing.totalPaperCost += p.paperCost;
        existing.totalTonerCost += p.tonerCost;
        existing.totalMaterialCost += p.materialCost;
        existing.realProfit = existing.classRevenue - existing.totalMaterialCost;
        existing.papers.push(p);
        if (p.status !== 'invoiced') existing.allInvoiced = false;
        if (!isCancelledOrReprint) {
          if (!DONE_PROD.has(p.status)) existing.allCompleted = false;
          if (PENDING_PROD.has(p.status)) existing.hasPendingProduction = true;
        }
        if (!isCancelledOrReprint) {
          if (p.actualPagesPerLearner != null) {
            existing.actualPagesPerLearner = (existing.actualPagesPerLearner ?? 0) + p.actualPagesPerLearner;
          }
          if (p.actualSheetsPerLearner != null) {
            existing.actualSheetsPerLearner = (existing.actualSheetsPerLearner ?? 0) + p.actualSheetsPerLearner;
          }
        }
        existing.totalWasteSheets += Number(p.wasteSheets || 0);
        existing.totalWastePages += Number(p.wastePages || 0);
      }
    });

    return Array.from(groups.values());
  }, [filteredPapers, customers]);

  // School-level Examination Batch grouping (one row per School + Assessment containing multiple classes)
  const schoolBatchSummaries = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        schoolCustomerId: string;
        schoolName: string;
        assessmentName: string;
        classes: typeof classSummaries;
        papers: ExamPaper[];
        totalLearners: number;
        totalPages: number;
        totalSheets: number;
        totalImpressions: number;
        totalPaperCost: number;
        totalTonerCost: number;
        totalMaterialCost: number;
        totalBilling: number;
        totalProfit: number;
      }
    >();

    classSummaries.forEach(cls => {
      const key = `${cls.schoolCustomerId}__${cls.assessmentName}`;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          key,
          schoolCustomerId: cls.schoolCustomerId,
          schoolName: cls.schoolName,
          assessmentName: cls.assessmentName,
          classes: [cls],
          papers: [...cls.papers],
          totalLearners: cls.learnersCount,
          totalPages: cls.totalPages,
          totalSheets: cls.totalSheets,
          totalImpressions: cls.totalImpressions,
          totalPaperCost: cls.totalPaperCost,
          totalTonerCost: cls.totalTonerCost,
          totalMaterialCost: cls.totalMaterialCost,
          totalBilling: cls.classRevenue,
          totalProfit: cls.realProfit,
        });
      } else {
        existing.classes.push(cls);
        existing.papers.push(...cls.papers);
        existing.totalLearners += cls.learnersCount;
        existing.totalPages += cls.totalPages;
        existing.totalSheets += cls.totalSheets;
        existing.totalImpressions += cls.totalImpressions;
        existing.totalPaperCost += cls.totalPaperCost;
        existing.totalTonerCost += cls.totalTonerCost;
        existing.totalMaterialCost += cls.totalMaterialCost;
        existing.totalBilling += cls.classRevenue;
        existing.totalProfit += cls.realProfit;
      }
    });

    return Array.from(map.values());
  }, [classSummaries]);

  const selectedSchoolBatch = useMemo(
    () => schoolBatchSummaries.find(b => b.key === selectedSchoolBatchKey) ?? null,
    [schoolBatchSummaries, selectedSchoolBatchKey]
  );

  const selectedClassQueue = useMemo(() => {
    if (!selectedSchoolBatch) return null;
    return (
      selectedSchoolBatch.classes.find(cls => cls.key === selectedClassQueueKey) ??
      selectedSchoolBatch.classes[0] ??
      null
    );
  }, [selectedSchoolBatch, selectedClassQueueKey]);

  useEffect(() => {
    if (selectedSchoolBatchKey && !selectedSchoolBatch) {
      setSelectedSchoolBatchKey(null);
      setSelectedClassQueueKey(null);
    }
  }, [selectedSchoolBatchKey, selectedSchoolBatch]);

  // Selection helpers
  const selectedPapers = useMemo(
    () => examPapers.filter(p => selectedPaperIds.includes(p.id) && p.status !== 'invoiced'),
    [examPapers, selectedPaperIds]
  );

  // Class-grouped consolidated billing breakdown for selected papers
  const selectedClassBillingGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        className: string;
        assessmentName: string;
        learnersCount: number;
        pricePerLearner: number;
        classAmount: number;
        materialCost: number;
        papers: ExamPaper[];
      }
    >();
    selectedPapers.forEach(p => {
      const k = `${p.className}__${p.assessmentName}`;
      const cur = map.get(k);
      if (!cur) {
        map.set(k, {
          className: p.className,
          assessmentName: p.assessmentName,
          learnersCount: p.learnersCount,
          pricePerLearner: p.pricePerLearner,
          classAmount: Math.round(p.learnersCount * p.pricePerLearner * 100) / 100,
          materialCost: p.materialCost,
          papers: [p],
        });
      } else {
        cur.materialCost = Math.round((cur.materialCost + p.materialCost) * 100) / 100;
        cur.papers.push(p);
      }
    });
    return Array.from(map.values());
  }, [selectedPapers]);

  const selectedSchoolIds = useMemo(
    () => Array.from(new Set(selectedPapers.map(p => p.schoolCustomerId))),
    [selectedPapers]
  );

  const hasMultipleSchoolsSelected = selectedSchoolIds.length > 1;
  const activeConsolidatedSchoolId = selectedSchoolIds.length === 1 ? selectedSchoolIds[0] : null;
  const activeConsolidatedSchool = activeConsolidatedSchoolId
    ? customers.find(c => c.id === activeConsolidatedSchoolId)
    : undefined;

  const schoolActiveContracts = useMemo(() => {
    if (!activeConsolidatedSchoolId) return [];
    return printingContracts.filter(
      c => c.schoolCustomerId === activeConsolidatedSchoolId && c.status === 'active'
    );
  }, [printingContracts, activeConsolidatedSchoolId]);

  const INVOICE_READY_STATUSES = ['completed', 'qc_passed', 'packed', 'dispatched', 'delivered'];

  const togglePaperSelection = (paper: ExamPaper) => {
    if (!INVOICE_READY_STATUSES.includes(paper.status)) return;
    setSelectedPaperIds(prev =>
      prev.includes(paper.id) ? prev.filter(id => id !== paper.id) : [...prev, paper.id]
    );
  };

  const handleSelectReadyForSchool = (schoolId: string) => {
    const readyIds = examPapers
      .filter(p => p.schoolCustomerId === schoolId && INVOICE_READY_STATUSES.includes(p.status))
      .map(p => p.id);
    setSelectedPaperIds(readyIds);
    if (readyIds.length === 0) {
      triggerShortcutNotice(
        'No completed or delivered, uninvoiced examination papers are ready for this school.',
        'warning'
      );
    }
  };

  const handleAddBatchRow = () => {
    const last = batchRows[batchRows.length - 1];
    setBatchRows(prev => [
      ...prev,
      {
        className: '',
        learnersCount: last?.learnersCount || 160,
        pricePerLearner: last?.pricePerLearner || 12.0,
        sheetsPerLearner: last?.sheetsPerLearner || 10,
        printedPagesPerLearner: last?.printedPagesPerLearner || 18,
        bindingType: 'Stapled',
      },
    ]);
  };

  const handleUpdateBatchRow = (
    index: number,
    field: keyof DraftBatchRow,
    value: string | number
  ) => {
    setBatchRows(prev =>
      prev.map((row, idx) => (idx === index ? { ...row, [field]: value } : row))
    );
  };

  const paperUnitCost = rawPaperItemId ? getRawUsageUnitCost(rawPaperItemId) : 0;
  const tonerUnitCost = rawTonerItemId ? getRawUsageUnitCost(rawTonerItemId) : 0;

  const duplicateClassNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of batchRows) {
      const key = r.className.trim().toLowerCase();
      if (!key) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return new Set(
      Array.from(counts.entries())
        .filter(([, c]) => c > 1)
        .map(([k]) => k)
    );
  }, [batchRows]);

  // Live batch preview cost, CPS (cost per sheet), and class-level revenue
  const batchPreview = useMemo(() => {
    let totalLearners = 0;
    let totalSheets = 0;
    let totalImp = 0;
    let revenue = 0;

    for (const r of batchRows) {
      const learners = Math.max(1, Number(r.learnersCount) || 1);
      const rate = Math.max(0, Number(r.pricePerLearner) || 0);
      const sheetsPerLrnr = Math.max(1, Number(r.sheetsPerLearner) || 1);
      const pagesPerLrnr = Math.max(1, Number(r.printedPagesPerLearner) || 1);
      totalLearners += learners;
      totalSheets += learners * sheetsPerLrnr;
      totalImp += learners * pagesPerLrnr;
      revenue += learners * rate;
    }

    const pCost = Math.round(totalSheets * paperUnitCost * 100) / 100;
    const tCost = Math.round(totalImp * tonerUnitCost * 100) / 100;
    const matCost = Math.round((pCost + tCost) * 100) / 100;
    const profit = Math.round((revenue - matCost) * 100) / 100;
    const avgCps = totalSheets > 0 ? matCost / totalSheets : 0;
    const costPerLearner = totalLearners > 0 ? matCost / totalLearners : 0;

    return {
      totalLearners,
      totalSheets,
      totalImp,
      pCost,
      tCost,
      matCost,
      revenue: Math.round(revenue * 100) / 100,
      profit,
      avgCps,
      costPerLearner,
    };
  }, [batchRows, paperUnitCost, tonerUnitCost]);

  const handleSubmitExamBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setBatchSubmitError(null);
    const validRows = batchRows.filter(r => r.className.trim());
    if (!schoolCustomerId || validRows.length === 0) return;

    if (duplicateClassNames.size > 0) {
      const msg = 'Each class row must have a unique class name inside the same examination batch.';
      setBatchSubmitError(msg);
      triggerShortcutNotice(msg, 'error');
      return;
    }
    if (!rawPaperItemId || !rawTonerItemId) {
      const msg = 'Select both raw paper and raw toner inventory items before queuing.';
      setBatchSubmitError(msg);
      triggerShortcutNotice(msg, 'error');
      return;
    }
    if (rawPaperItemId === rawTonerItemId) {
      const msg = 'Raw paper and raw toner must reference different inventory items.';
      setBatchSubmitError(msg);
      triggerShortcutNotice(msg, 'error');
      return;
    }

    setBatchSubmitting(true);
    try {
      const created = await addExamPapersBatch(
        validRows.map(row => {
          const learners = Math.max(1, Math.trunc(Number(row.learnersCount) || 1));
          const sheetsPerLearner = Math.max(1, Math.trunc(Number(row.sheetsPerLearner) || 1));
          const printedPagesPerLearner = Math.max(
            1,
            Math.trunc(Number(row.printedPagesPerLearner) || 1)
          );
          return {
            schoolCustomerId,
            assessmentName,
            className: row.className.trim(),
            learnersCount: learners,
            pricePerLearner: Math.max(0, Number(row.pricePerLearner) || 0),
            subjectName: DEFAULT_CLASS_PACK_SUBJECT,
            pages: printedPagesPerLearner,
            sheetsPerLearner,
            copies: learners,
            paperSize,
            printSide,
            bindingType: row.bindingType,
            printingItemId: printingItemId || undefined,
            rawPaperItemId: rawPaperItemId || undefined,
            rawTonerItemId: rawTonerItemId || undefined,
            ratePerPage: 0,
            status: 'queued',
            productionDate,
            notes: withBranchNote(notes, selectedExamBranch) || '',
          };
        }),
        { submissionId: batchSubmissionId }
      );
      const school = customers.find(c => c.id === schoolCustomerId);
      const uniqueClasses = Array.from(new Set(validRows.map(r => r.className.trim())));
      const totalSheetsQueued = created.reduce((s, p) => s + (p.sheetsUsed || 0), 0);
      const totalMatCost = created.reduce((s, p) => s + (p.materialCost || 0), 0);
      const batchCps = totalSheetsQueued > 0 ? totalMatCost / totalSheetsQueued : 0;
      const classRevMap = new Map<string, number>();
      created.forEach(p => {
        const clsKey = `${p.assessmentName}__${p.className}`;
        if (!classRevMap.has(clsKey)) {
          classRevMap.set(clsKey, Number(p.learnersCount || 0) * Number(p.pricePerLearner || 0));
        }
      });
      const totalBatchBilling =
        classRevMap.size > 0
          ? Array.from(classRevMap.values()).reduce((s, v) => s + v, 0)
          : batchPreview.revenue;
      triggerShortcutNotice(
        `Server confirmed ${created.length} class examination job(s) in the production queue.`
      );
      showTransactionSuccess?.({
        title: 'Examination Batch Scheduled Successfully',
        subtitle: `${created.length} class exam pack${created.length === 1 ? '' : 's'} queued in production.`,
        documentType: 'Examination Batch',
        documentNumber: created[0]?.jobNumber || assessmentName,
        amountLabel: formatCurrency(totalBatchBilling, currency),
        statusLabel: 'Queued',
        details: [
          { label: 'School', value: school?.companyName || '—', emphasis: true },
          ...(selectedExamBranch ? [{ label: 'Branch', value: selectedExamBranch.branchName }] : []),
          { label: 'Assessment', value: assessmentName },
          { label: 'Classes', value: uniqueClasses.join(', ') || '—' },
          { label: 'Total Learners', value: batchPreview.totalLearners.toLocaleString(), mono: true },
          { label: 'Production Date', value: productionDate, mono: true },
          ...(totalSheetsQueued > 0 ? [{ label: 'Est. Sheets', value: totalSheetsQueued.toLocaleString(), mono: true }] : []),
          ...(canReadCosts && totalMatCost > 0 ? [{ label: 'Est. Material Cost', value: formatCurrency(totalMatCost, currency), mono: true }] : []),
          ...(canReadCosts && batchCps > 0 ? [{ label: 'Avg. CPS', value: `${currencySymbol}${batchCps.toFixed(4)}/sh`, mono: true }] : []),
        ],
        onPreview: created.length > 0 ? () => openExamSheetPreview(created) : undefined,
        previewLabel: 'Preview Batch Sheet',
      });
      setIsAddModalOpen(false);
    } catch (err: any) {
      const msg = err?.message || 'The server rejected the examination batch. Nothing was created.';
      setBatchSubmitError(msg);
      triggerShortcutNotice(msg, 'error');
    } finally {
      setBatchSubmitting(false);
    }
  };

  const completeTargetClass = useMemo(
    () => classSummaries.find(c => c.key === completeTargetClassKey) ?? null,
    [classSummaries, completeTargetClassKey]
  );

  const openCompleteProductionModal = (cls: (typeof classSummaries)[number]) => {
    setCompleteTargetClassKey(cls.key);
    setCompletePagesPerLearner(String(cls.actualPagesPerLearner ?? Math.max(1, cls.totalPages || 1)));
    setCompleteSheetsPerLearner(String(cls.actualSheetsPerLearner ?? Math.max(1, cls.estSheetsPerLearner || 1)));
    setCompleteWasteSheets('0');
    setCompleteWastePages('0');
    setCompleteNotes('');
    setCompleteError(null);
  };

  const completePreview = useMemo(() => {
    if (!completeTargetClass) return null;
    const leadPaper = completeTargetClass.papers[0];
    const learners = completeTargetClass.learnersCount;
    const teacherCopies = leadPaper?.teacherCopies ?? 2;
    const productionCopies = leadPaper?.plannedProductionQuantity ?? (learners + teacherCopies);
    const pagesPerLearner = Math.max(0, Math.trunc(Number(completePagesPerLearner) || 0));
    const sheetsPerLearner = Math.max(0, Math.trunc(Number(completeSheetsPerLearner) || 0));
    const wasteSheets = Math.max(0, Math.trunc(Number(completeWasteSheets) || 0));
    const wastePages = Math.max(0, Math.trunc(Number(completeWastePages) || 0));
    const goodSheets = sheetsPerLearner * productionCopies;
    const totalSheets = goodSheets + wasteSheets;
    const goodPrintedPages = pagesPerLearner * productionCopies;
    const totalPrintedPages = goodPrintedPages + wastePages;
    const paperItemId = leadPaper?.rawPaperItemId || rawPaperItemId;
    const tonerItemId = leadPaper?.rawTonerItemId || rawTonerItemId;
    const pCostUnit = paperItemId ? getRawUsageUnitCost(paperItemId) : 0;
    const tCostUnit = tonerItemId ? getRawUsageUnitCost(tonerItemId) : 0;
    const goodPaperCost = goodSheets * pCostUnit;
    const wastePaperCost = wasteSheets * pCostUnit;
    const goodTonerCost = goodPrintedPages * tCostUnit;
    const wasteTonerCost = wastePages * tCostUnit;
    return {
      learners,
      teacherCopies,
      productionCopies,
      pagesPerLearner,
      sheetsPerLearner,
      wasteSheets,
      wastePages,
      goodSheets,
      totalSheets,
      goodPrintedPages,
      totalPrintedPages,
      goodPaperCost,
      wastePaperCost,
      goodTonerCost,
      wasteTonerCost,
      totalPaperCost: goodPaperCost + wastePaperCost,
      totalTonerCost: goodTonerCost + wasteTonerCost,
      totalMaterialCost: goodPaperCost + wastePaperCost + goodTonerCost + wasteTonerCost,
      totalWasteCost: wastePaperCost + wasteTonerCost,
      paperItemName: inventoryItems.find(i => i.id === paperItemId)?.name || 'Raw Paper',
      tonerItemName: inventoryItems.find(i => i.id === tonerItemId)?.name || 'Raw Toner',
    };
  }, [
    completeTargetClass,
    completePagesPerLearner,
    completeSheetsPerLearner,
    completeWasteSheets,
    completeWastePages,
    rawPaperItemId,
    rawTonerItemId,
    getRawUsageUnitCost,
    inventoryItems,
  ]);

  const handleConfirmCompleteClassProduction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!completeTargetClass || !completePreview) return;
    setCompleteError(null);
    const batchId =
      completeTargetClass.batchId ??
      completeTargetClass.papers.find(p => p.batchId != null)?.batchId;
    if (!batchId) {
      setCompleteError('This class does not have an associated server batch ID.');
      return;
    }
    const pages = Number(completePagesPerLearner);
    const sheets = Number(completeSheetsPerLearner);
    const wasteSheets = Number(completeWasteSheets || 0);
    const wastePages = Number(completeWastePages || 0);
    if (!Number.isInteger(pages) || pages <= 0) {
      setCompleteError('Exact printed pages per learner must be a positive whole number.');
      return;
    }
    if (!Number.isInteger(sheets) || sheets <= 0) {
      setCompleteError('Exact sheets per learner must be a positive whole number.');
      return;
    }
    if (!Number.isInteger(wasteSheets) || wasteSheets < 0) {
      setCompleteError('Wasted paper sheets must be a non-negative whole number.');
      return;
    }
    if (!Number.isInteger(wastePages) || wastePages < 0) {
      setCompleteError('Wasted printed pages must be a non-negative whole number.');
      return;
    }

    setCompleteSubmitting(true);
    try {
      await completeExamClassProduction(batchId, {
        actualPagesPerLearner: pages,
        actualSheetsPerLearner: sheets,
        wastageSheets: wasteSheets,
        wastagePrintedPages: wastePages,
        notes: completeNotes.trim() || undefined,
      });
      triggerShortcutNotice(
        `Completed ${completeTargetClass.className} and deducted ${completePreview.totalSheets.toLocaleString()} sheets & ${completePreview.totalPrintedPages.toLocaleString()} printed pages from inventory.`,
        'success'
      );
      setCompleteTargetClassKey(null);
    } catch (err: any) {
      const msg = err?.message || 'Could not complete class production.';
      setCompleteError(msg);
      triggerShortcutNotice(msg, 'error');
    } finally {
      setCompleteSubmitting(false);
    }
  };

  const openExamTimeline = async (paper: ExamPaper) => {
    setTimelinePaper(paper);
    setTimelineEvents([]);
    setTimelineLoading(true);
    try {
      setTimelineEvents(await getExamPaperEvents(paper.id));
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Could not load the production timeline.', 'error');
    } finally {
      setTimelineLoading(false);
    }
  };

  const openExamReconciliation = async () => {
    setReconciliationOpen(true);
    setReconciliation(null);
    try {
      setReconciliation(await getExamReconciliation());
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Could not load the reconciliation report.', 'error');
    }
  };

  const handleCancelExamPaper = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget || !cancelReason.trim()) return;
    setExamActionBusy(true);
    try {
      await cancelExamPaper(cancelTarget.id, { reason: cancelReason.trim() });
      triggerShortcutNotice(`Cancelled ${cancelTarget.jobNumber} and released its commitments.`);
      setCancelTarget(null);
      setCancelReason('');
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'The server rejected the cancellation.', 'error');
    } finally {
      setExamActionBusy(false);
    }
  };

  const handleReprintExamPaper = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reprintTarget || !reprintReason.trim()) return;
    setExamActionBusy(true);
    try {
      const created = await reprintExamPaper(reprintTarget.id, {
        reason: reprintReason.trim(),
        copies: reprintCopies > 0 ? reprintCopies : undefined,
      });
      triggerShortcutNotice(
        `Created controlled reprint ${created?.jobNumber || ''} for ${reprintTarget.jobNumber}.`
      );
      setReprintTarget(null);
      setReprintReason('');
      setReprintCopies(0);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'The server rejected the reprint.', 'error');
    } finally {
      setExamActionBusy(false);
    }
  };

  const handleOpenConsolidatedReview = (paperIdsOverride?: string[]) => {
    if (paperIdsOverride) {
      setSelectedPaperIds(paperIdsOverride);
    }
    setSelectedContractId('');
    setSelectedAssessmentNumber('');
    setInvoiceNotes('');
    setIsInvoiceReviewOpen(true);
  };

  const openLinkedInvoicePreview = async (ref?: {
    invoiceId?: string;
    backendInvoiceId?: number;
  }) => {
    if (ref?.backendInvoiceId) {
      try {
        const raw = await documentsApi.getDocumentPreview('invoice', ref.backendInvoiceId);
        openDocumentPreview(mapApiPreviewToModel(raw, currency));
        return;
      } catch {
        // fallback to local invoice
      }
    }
    if (ref?.invoiceId) {
      const localInv = getInvoiceById(ref.invoiceId);
      if (localInv) {
        const customer = customers.find(c => c.id === localInv.customerId);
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

  const openExamSheetPreview = (papers: ExamPaper[]) => {
    if (papers.length === 0) return;
    const school = customers.find(c => c.id === papers[0].schoolCustomerId);
    openDocumentPreview(
      mapExamBatchToPreviewModel({
        papers,
        customer: school,
        companyProfile,
        companyNameOverride: activeCompany?.name,
        includeCosts: canReadCosts,
        onInvoiceGenerated: ({ apiInvoice, localInvoice }) => {
          linkExamPapersInvoice(
            papers.map(p => p.id),
            {
              invoiceId: localInvoice?.id,
              backendInvoiceId: apiInvoice.id,
              invoiceNumber: apiInvoice.invoiceNumber,
            }
          );
        },
      })
    );
  };

  const handleConfirmConsolidatedInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedPapers.length === 0 || hasMultipleSchoolsSelected) return;

    let created: Awaited<ReturnType<typeof createConsolidatedSchoolInvoice>> = null;
    try {
      created = await createConsolidatedSchoolInvoice(
        selectedPapers.map(p => p.id),
        {
          includeTax: invoiceIncludeTax,
          notes: invoiceNotes || undefined,
          contractId: selectedContractId || undefined,
          assessmentNumber:
            selectedContractId && selectedAssessmentNumber !== ''
              ? Number(selectedAssessmentNumber)
              : undefined,
        }
      );
    } catch (err: any) {
      triggerShortcutNotice(
        err?.message || 'Invoice generation failed. No invoice was posted.',
        'error'
      );
      return;
    }

    if (created) {
      const createdInv = created;
      const classLineCount = selectedClassBillingGroups.length;
      const customer = customers.find(c => c.id === createdInv.customerId);
      const openCreatedPreview = async () => {
        if (createdInv.backendInvoiceId) {
          try {
            const raw = await documentsApi.getDocumentPreview('invoice', createdInv.backendInvoiceId);
            openDocumentPreview(mapApiPreviewToModel(raw, currency));
            return;
          } catch {
            // fallback to local preview
          }
        }
        openDocumentPreview(
          mapLocalInvoiceToPreviewModel({
            invoice: createdInv,
            customer,
            companyProfile,
            companyNameOverride: activeCompany?.name,
          })
        );
      };
      setSelectedPaperIds([]);
      setIsInvoiceReviewOpen(false);
      const invTotalLabel = formatCurrency(createdInv.total || consolidatedSubtotal, currency);
      triggerShortcutNotice(
        `Created consolidated invoice ${createdInv.invoiceNumber} (${classLineCount} class lines, Profit: ${formatCurrency(createdInv.grossProfit || 0, currency)})`
      );
      showTransactionSuccess?.({
        title: 'Examination Invoice Created Successfully',
        subtitle: 'Consolidated school invoice posted to Accounts Receivable & GL.',
        documentType: 'Invoice',
        documentNumber: createdInv.invoiceNumber,
        amountLabel: invTotalLabel,
        statusLabel: 'Posted',
        details: [
          { label: 'School', value: customer?.companyName || '—', emphasis: true },
          { label: 'Class Lines', value: `${classLineCount} class${classLineCount === 1 ? '' : 'es'}` },
          { label: 'Date', value: createdInv.date || new Date().toISOString().split('T')[0], mono: true },
          ...(canReadCosts ? [{ label: 'Est. Profit', value: formatCurrency(createdInv.grossProfit || 0, currency), mono: true }] : []),
        ],
        onPreview: () => { void openCreatedPreview(); },
        previewLabel: 'Preview Invoice',
        sendPayload: {
          documentType: 'Invoice',
          documentNumber: createdInv.invoiceNumber,
          documentKind: 'invoice',
          documentId: createdInv.backendInvoiceId || undefined,
          customerId: createdInv.customerId,
          sourceModule: 'exam_consolidated_invoice',
          recipientName: customer?.companyName || undefined,
          recipientEmail: customer?.email || undefined,
          recipientPhone: customer?.phone || undefined,
          amountLabel: invTotalLabel,
          statusLabel: 'Open',
          dateLabel: createdInv.date,
        },
      });
    }
  };

  // KPIs (Class-deduplicated revenue so multi-subject classes aren't double-counted)
  const queuedOrPrintingCount = examPapers.filter(
    p => p.status === 'queued' || p.status === 'printing'
  ).length;
  const readyToInvoiceCount = examPapers.filter(p => INVOICE_READY_STATUSES.includes(p.status)).length;
  const readyClassRevenue = useMemo(() => {
    const m = new Map<string, number>();
    examPapers
      .filter(p => INVOICE_READY_STATUSES.includes(p.status))
      .forEach(p => {
        const k = `${p.schoolCustomerId}__${p.assessmentName}__${p.className}`;
        if (!m.has(k)) m.set(k, p.learnersCount * p.pricePerLearner);
      });
    return Array.from(m.values()).reduce((s, v) => s + v, 0);
  }, [examPapers]);

  const totalExamProfit = useMemo(() => {
    const revMap = new Map<string, number>();
    let matSum = 0;
    examPapers.forEach(p => {
      const k = `${p.schoolCustomerId}__${p.assessmentName}__${p.className}`;
      if (!revMap.has(k)) revMap.set(k, p.learnersCount * p.pricePerLearner);
      matSum += p.materialCost || 0;
    });
    const revSum = Array.from(revMap.values()).reduce((s, v) => s + v, 0);
    return { revSum, matSum, profit: revSum - matSum };
  }, [examPapers]);

  const consolidatedSubtotal = selectedClassBillingGroups.reduce((s, g) => s + g.classAmount, 0);
  const consolidatedMaterialCost = selectedClassBillingGroups.reduce((s, g) => s + g.materialCost, 0);
  const consolidatedProfit = Math.round((consolidatedSubtotal - consolidatedMaterialCost) * 100) / 100;
  const consolidatedTax = invoiceIncludeTax
    ? Math.round(consolidatedSubtotal * companyProfile.salesTaxRate * 100) / 100
    : 0;
  // Client-side receipt preview for the invoice modal (design pass only).
  const invDiscountAmount = (() => {
    const raw = Number(invDiscount);
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    const amt = invDiscountMode === '%'
      ? (consolidatedSubtotal * raw) / 100
      : raw;
    return Math.min(Math.round(amt * 100) / 100, consolidatedSubtotal);
  })();
  const invChargeAmount = (() => {
    const raw = Number(invCharge);
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) / 100 : 0;
  })();
  const invPreviewTotal = Math.max(
    0,
    Math.round((consolidatedSubtotal - invDiscountAmount + invChargeAmount + consolidatedTax) * 100) / 100,
  );

  const buildExamActionContext = (record: any, pendingId?: string | null): ActionEligibilityContext<any> => ({
    authenticated,
    permissions,
    role: activeCompany?.role || null,
    companyId: activeCompany?.id ?? null,
    moduleKey: 'examination',
    entityType: 'exam_paper',
    record,
    recordStatus: record?.status,
    pendingActionIds: pendingId ? [pendingId] : [],
  });

  const renderClassActions = (cls: any) => {
    const uninvoicedIds = cls.papers
      .filter((p: any) => INVOICE_READY_STATUSES.includes(p.status))
      .map((p: any) => p.id);
    const defs: AdvancedActionDefinition<any>[] = [
      {
        id: 'exam.preview-class-sheet',
        label: 'Preview Production Sheet',
        icon: <Eye className="w-3.5 h-3.5 text-slate-700" />,
        group: 'view',
        groupLabel: 'Document',
        requiredPermission: 'exams:view',
        execute: async () => openExamSheetPreview(cls.papers),
      },
    ];
    if (cls.hasPendingProduction) {
      defs.push({
        id: 'exam.complete-class-production',
        label: 'Complete Production',
        icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />,
        group: 'process',
        groupLabel: 'Production',
        requiredPermission: 'exams:produce',
        execute: async () => openCompleteProductionModal(cls),
      });
    }
    if (uninvoicedIds.length > 0) {
      defs.push({
        id: 'exam.select-class-papers',
        label: `Select ${uninvoicedIds.length} Class Papers`,
        icon: <Layers className="w-3.5 h-3.5 text-blue-600" />,
        group: 'process',
        groupLabel: 'Actions',
        requiredPermission: 'exams:view',
        execute: async () => setSelectedPaperIds(uninvoicedIds),
      });
      defs.push({
        id: 'exam.invoice-class-now',
        label: 'Invoice This Class Now',
        icon: <FileText className="w-3.5 h-3.5 text-emerald-600" />,
        group: 'process',
        groupLabel: 'Actions',
        requiredPermission: 'exams:invoice',
        execute: async () => handleOpenConsolidatedReview(uninvoicedIds),
      });
    } else if (cls.allInvoiced) {
      defs.push({
        id: 'exam.preview-linked-invoice',
        label: 'Preview Linked Invoice',
        icon: <FileText className="w-3.5 h-3.5 text-blue-600" />,
        group: 'view',
        groupLabel: 'Document',
        requiredPermission: 'invoices:read',
        execute: async () => openLinkedInvoicePreview(cls.papers.find((p: any) => p.backendInvoiceId || p.invoiceId) || cls.papers[0]),
      });
    }
    const ctx = buildExamActionContext(cls, null);
    const resolved = resolveActions(defs, ctx);
    if (resolved.length === 0) return null;
    return (
      <AdvancedActionsMenu<any>
        label={`Actions for ${cls.className}`}
        actions={resolved}
        executionContext={ctx}
        idempotencyRecordKey={cls.key}
        notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
        onExecuteAction={async (action) => {
          const def = action.definition;
          if (typeof def.execute === 'function') await def.execute(ctx, { notify: (m, t) => triggerShortcutNotice(m, t) });
        }}
      />
    );
  };

  const renderPaperActions = (paper: any) => {
    const defs: AdvancedActionDefinition<any>[] = [
      {
        id: 'exam.preview-paper-sheet',
        label: 'Preview Production Sheet',
        icon: <Eye className="w-3.5 h-3.5 text-slate-700" />,
        group: 'view',
        groupLabel: 'Document',
        requiredPermission: 'exams:view',
        execute: async () => openExamSheetPreview([paper]),
      },
      {
        id: 'exam.timeline',
        label: 'Production Timeline & Audit',
        icon: <History className="w-3.5 h-3.5 text-slate-700" />,
        group: 'view',
        groupLabel: 'Audit',
        requiredPermission: 'exams:view',
        execute: async () => openExamTimeline(paper),
      },
    ];
    if (paper.status === 'queued') {
      defs.push({ id: 'exam.edit-paper', label: 'Edit Paper Details (before production)', icon: <FileText className="w-3.5 h-3.5 text-slate-600" />, group: 'admin', groupLabel: 'Other', requiredPermission: 'exams:edit', execute: async () => {
        const subjectRaw = await appDialog.prompt({
          title: `Edit ${paper.jobNumber}`,
          message: 'Update the examination subject name before production starts.',
          label: 'Subject name',
          defaultValue: paper.subjectName,
          required: true,
        });
        if (subjectRaw == null) return;
        const copiesRaw = await appDialog.prompt({
          title: `Edit ${paper.jobNumber} Copies`,
          message: `Learner copies for ${paper.jobNumber} (teacher copies stay fixed at ${paper.teacherCopies ?? 2}).`,
          label: 'Learner copies',
          defaultValue: String(paper.copies),
          inputType: 'number',
          required: true,
        });
        if (copiesRaw == null) return;
        const copies = Number(copiesRaw);
        if (!Number.isInteger(copies) || copies <= 0) { triggerShortcutNotice('Copies must be a positive integer.', 'error'); return; }
        const pagesRaw = await appDialog.prompt({
          title: `Edit ${paper.jobNumber} Pages`,
          message: `Update the total page count for ${paper.jobNumber}.`,
          label: 'Page count',
          defaultValue: String(paper.pages),
          inputType: 'number',
          required: true,
        });
        if (pagesRaw == null) return;
        const pages = Number(pagesRaw);
        if (!Number.isInteger(pages) || pages <= 0) { triggerShortcutNotice('Pages must be a positive integer.', 'error'); return; }
        try {
          await editExamPaper(paper.id, { subjectName: subjectRaw.trim(), copies, pages, reason: 'Edited before production' });
          triggerShortcutNotice(`Updated ${paper.jobNumber}.`);
        } catch (err: any) {
          triggerShortcutNotice(err?.message || 'The server rejected the edit.', 'error');
        }
      } });
      defs.push({ id: 'exam.start-printing', label: 'Start Press Printing (Reserve & Issue Materials)', icon: <Printer className="w-3.5 h-3.5 text-amber-600" />, group: 'process', groupLabel: 'Production', requiredPermission: 'exams:produce', execute: async () => { try { await updateExamPaperStatus(paper.id, 'printing'); } catch (err: any) { triggerShortcutNotice(err?.message || 'The server rejected the production start.', 'error'); } } });
    }
    if (paper.status === 'printing') {
      defs.push({ id: 'exam.complete-print', label: 'Pass QC & Complete Production', icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />, group: 'process', groupLabel: 'Quality Control', requiredPermission: 'exams:qc', execute: async () => { try { await updateExamPaperStatus(paper.id, 'completed'); triggerShortcutNotice(`Completed ${paper.jobNumber} and recorded QC approval`); } catch (err: any) { triggerShortcutNotice(err?.message || 'The server rejected the QC pass.', 'error'); } } });
      defs.push({ id: 'exam.qc-hold', label: 'Place on QC Hold', icon: <AlertCircle className="w-3.5 h-3.5 text-rose-600" />, group: 'process', groupLabel: 'Quality Control', requiredPermission: 'exams:qc', execute: async () => {
        const reason = await appDialog.prompt({
          title: `QC Hold — ${paper.jobNumber}`,
          message: `Specify the quality-control reason for holding ${paper.jobNumber}.`,
          label: 'QC hold reason',
          required: true,
          destructive: true,
          multiline: true,
        });
        if (!reason?.trim()) return;
        try { await updateExamPaperStatus(paper.id, 'qc_hold', { reason: reason.trim() }); triggerShortcutNotice(`${paper.jobNumber} placed on QC hold.`); } catch (err: any) { triggerShortcutNotice(err?.message || 'The server rejected the QC hold.', 'error'); }
      } });
    }
    if (paper.status === 'qc_hold') {
      defs.push({ id: 'exam.qc-rework', label: 'Authorise Rework (back to press)', icon: <RotateCcw className="w-3.5 h-3.5 text-amber-600" />, group: 'process', groupLabel: 'Quality Control', requiredPermission: 'exams:produce', execute: async () => {
        const reason = await appDialog.prompt({
          title: `Authorise Rework — ${paper.jobNumber}`,
          message: `Enter the rework authorisation reason for returning ${paper.jobNumber} to press.`,
          label: 'Rework reason',
          required: true,
          tone: 'amber',
          multiline: true,
        });
        if (!reason?.trim()) return;
        try { await updateExamPaperStatus(paper.id, 'printing', { reason: reason.trim() }); triggerShortcutNotice(`${paper.jobNumber} authorised for rework.`); } catch (err: any) { triggerShortcutNotice(err?.message || 'The server rejected the rework.', 'error'); }
      } });
    }
    if (paper.status === 'completed' || paper.status === 'qc_passed') {
      defs.push({ id: 'exam.pack', label: 'Record Packing', icon: <Package className="w-3.5 h-3.5 text-indigo-600" />, group: 'process', groupLabel: 'Dispatch', requiredPermission: 'exams:dispatch', execute: async () => {
        const countRaw = await appDialog.prompt({
          title: `Record Packing — ${paper.jobNumber}`,
          message: `Enter the number of sealed packages for ${paper.jobNumber}.`,
          label: 'Package count',
          defaultValue: '1',
          inputType: 'number',
          required: true,
        });
        if (countRaw == null) return;
        const count = Number(countRaw);
        if (!Number.isInteger(count) || count < 0) { triggerShortcutNotice('Package count must be a non-negative integer.', 'error'); return; }
        const seal = await appDialog.prompt({
          title: `Seal Reference — ${paper.jobNumber}`,
          message: 'Enter an optional tamper-evident seal reference.',
          label: 'Seal reference (optional)',
          defaultValue: '',
        });
        if (seal === null) return;
        try { await updateExamPaperStatus(paper.id, 'packed', { packageCount: count, sealReference: seal || null }); triggerShortcutNotice(`Packed ${paper.jobNumber}.`); } catch (err: any) { triggerShortcutNotice(err?.message || 'The server rejected the packing record.', 'error'); }
      } });
    }
    if (paper.status === 'completed' || paper.status === 'packed') {
      defs.push({ id: 'exam.dispatch', label: 'Record Dispatch', icon: <Truck className="w-3.5 h-3.5 text-indigo-600" />, group: 'process', groupLabel: 'Dispatch', requiredPermission: 'exams:dispatch', execute: async () => { try { await updateExamPaperStatus(paper.id, 'dispatched'); triggerShortcutNotice(`Dispatched ${paper.jobNumber}.`); } catch (err: any) { triggerShortcutNotice(err?.message || 'The server rejected the dispatch.', 'error'); } } });
    }
    if (['completed', 'qc_passed', 'packed', 'dispatched'].includes(paper.status)) {
      defs.push({ id: 'exam.deliver-paper', label: 'Record Delivery to School', icon: <Truck className="w-3.5 h-3.5 text-blue-600" />, group: 'process', groupLabel: 'Delivery', requiredPermission: 'exams:deliver', execute: async () => { try { await deliverExamPaper(paper.id); triggerShortcutNotice(`Recorded delivery for ${paper.jobNumber}`); } catch (err: any) { triggerShortcutNotice(err?.message || 'The server rejected the delivery.', 'error'); } } });
    }
    if (INVOICE_READY_STATUSES.includes(paper.status)) {
      defs.push({ id: 'exam.select-school-ready', label: 'Select All Ready for School', icon: <Layers className="w-3.5 h-3.5 text-blue-600" />, group: 'process', groupLabel: 'Actions', requiredPermission: 'exams:view', execute: async () => handleSelectReadyForSchool(paper.schoolCustomerId) });
      defs.push({ id: 'exam.invoice-now', label: 'Invoice This Paper Now', icon: <FileText className="w-3.5 h-3.5 text-emerald-600" />, group: 'process', groupLabel: 'Actions', requiredPermission: 'exams:invoice', execute: async () => handleOpenConsolidatedReview([paper.id]) });
    } else if (paper.status === 'invoiced') {
      defs.push({ id: 'exam.preview-linked-invoice', label: 'Preview Linked Invoice', icon: <FileText className="w-3.5 h-3.5 text-blue-600" />, group: 'view', groupLabel: 'Document', requiredPermission: 'invoices:read', execute: async () => openLinkedInvoicePreview(paper) });
    }
    if (['printing', 'qc_hold', 'qc_passed', 'completed', 'packed', 'dispatched', 'delivered', 'invoiced'].includes(paper.status)) {
      defs.push({ id: 'exam.reprint', label: 'Raise Controlled Reprint', icon: <RotateCcw className="w-3.5 h-3.5 text-rose-600" />, group: 'process', groupLabel: 'Quality Control', requiredPermission: 'exams:produce', execute: async () => { setReprintTarget(paper); setReprintReason(''); setReprintCopies(Number(paper.copies) || 0); } });
    }
    if (!['dispatched', 'delivered', 'invoiced', 'cancelled'].includes(paper.status)) {
      defs.push({ id: 'exam.cancel-paper', label: 'Cancel Examination Paper', icon: <Ban className="w-3.5 h-3.5 text-rose-600" />, group: 'danger', groupLabel: 'Sensitive operations', destructive: true, risk: 'destructive', requiredPermission: 'exams:cancel', execute: async () => { setCancelTarget(paper); setCancelReason(''); } });
    }
    defs.push({ id: 'exam.copy-job', label: 'Copy Job Number', icon: <Copy className="w-3.5 h-3.5" />, group: 'admin', groupLabel: 'Other', requiredPermission: 'exams:view', execute: async () => { await navigator.clipboard?.writeText(paper.jobNumber); triggerShortcutNotice(`Copied ${paper.jobNumber}`); } });
    if (!['invoiced', 'cancelled', 'delivered'].includes(paper.status)) {
      defs.push({ id: 'exam.delete-job', label: 'Remove Uninvoiced Job', icon: <Trash2 className="w-3.5 h-3.5" />, group: 'danger', groupLabel: 'Sensitive operations', destructive: true, risk: 'destructive', requiredPermission: 'exams:cancel', confirmation: { title: `Remove ${paper.jobNumber}`, message: 'Remove this uninvoiced job?', confirmLabel: 'Remove', destructive: true }, execute: async () => deleteExamPaper(paper.id) });
    }
    const ctx = buildExamActionContext(paper, null);
    const resolved = resolveActions(defs, ctx);
    if (resolved.length === 0) return null;
    return (
      <AdvancedActionsMenu<any>
        label={`Actions for ${paper.jobNumber}`}
        actions={resolved}
        executionContext={ctx}
        idempotencyRecordKey={paper.id}
        notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
        onExecuteAction={async (action) => {
          const def = action.definition;
          if (typeof def.execute === 'function') await def.execute(ctx, { notify: (m, t) => triggerShortcutNotice(m, t) });
        }}
      />
    );
  };

  const statusTabs = [
    { id: 'all', label: 'All' },
    { id: 'queued', label: 'Queued' },
    { id: 'printing', label: 'Printing' },
    { id: 'qc_hold', label: 'QC Hold' },
    { id: 'qc_passed', label: 'QC Passed' },
    { id: 'completed', label: 'Completed' },
    { id: 'packed', label: 'Packed' },
    { id: 'dispatched', label: 'Dispatched' },
    { id: 'delivered', label: 'Delivered' },
    { id: 'invoiced', label: 'Invoiced' },
    { id: 'cancelled', label: 'Cancelled' },
  ] as const;

  const paperStatusPill = (paper: ExamPaper) => {
    const base = 'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-2xs font-medium ring-1 ring-inset';
    if (paper.status === 'queued') return <span className={`${base} bg-slate-100 text-slate-700 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700`}><Clock className="h-3 w-3" />Queued</span>;
    if (paper.status === 'printing') return <span className={`${base} bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/20`}><Printer className="h-3 w-3" />On Press</span>;
    if (paper.status === 'qc_hold') return <span className={`${base} bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-500/20`}><AlertCircle className="h-3 w-3" />QC Hold</span>;
    if (paper.status === 'completed' || paper.status === 'qc_passed') return <span className={`${base} bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/20`}><CheckCircle2 className="h-3 w-3" />QC Passed</span>;
    if (paper.status === 'packed') return <span className={`${base} bg-indigo-50 text-indigo-700 ring-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-300 dark:ring-indigo-500/20`}><Package className="h-3 w-3" />Packed</span>;
    if (paper.status === 'dispatched') return <span className={`${base} bg-violet-50 text-violet-700 ring-violet-200 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-500/20`}><Truck className="h-3 w-3" />Dispatched</span>;
    if (paper.status === 'cancelled') return <span className={`${base} bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-500/20`}><Ban className="h-3 w-3" />Cancelled</span>;
    if (paper.status === 'delivered') return <span className={`${base} bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-500/20`}><Truck className="h-3 w-3" />Delivered</span>;
    if (paper.status === 'invoiced') return (
      <span className="inline-flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => openLinkedInvoicePreview(paper)}
          title="Preview Linked Invoice"
          className={`${base} bg-teal-50 text-teal-700 ring-teal-200 hover:bg-teal-100 dark:bg-teal-500/10 dark:text-teal-300 dark:ring-teal-500/20`}
        >
          <FileText className="h-3 w-3" />Invoiced
        </button>
        {paper.linkedInvoiceNumber && (
          <RecordNumberLink
            number={paper.linkedInvoiceNumber}
            showIcon
            title={`Open invoice list and highlight ${paper.linkedInvoiceNumber}`}
            onClick={() => {
              openInvoiceRecord({
                invoiceId: paper.backendInvoiceId,
                invoiceNumber: paper.linkedInvoiceNumber,
                tab: 'invoices',
                mode: 'highlight',
              });
              setCurrentView('invoices');
            }}
          />
        )}
      </span>
    );
    return <span className={`${base} bg-slate-100 text-slate-700 ring-slate-200`}>{paper.status}</span>;
  };

  return (
    <PageShell>
      {!selectedSchoolBatch && (
        <>
      <PageHeader
        title="Examination Printing"
        subtitle="Per-learner class billing, production, delivery, and consolidated invoicing."
        icon={<BookOpen className="h-4 w-4" />}
        actions={
          <>
            {selectedPapers.length > 0 && (
              <button
                onClick={() => handleOpenConsolidatedReview()}
                disabled={hasMultipleSchoolsSelected}
                className="btn btn-primary btn-sm disabled:opacity-50"
              >
                <FileText className="h-3.5 w-3.5" />
                Invoice {selectedClassBillingGroups.length} class{selectedClassBillingGroups.length === 1 ? '' : 'es'} · {formatCurrency(consolidatedSubtotal, currency)}
              </button>
            )}
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={exportingExcel}
              className="btn btn-secondary btn-sm disabled:opacity-50"
            >
              {exportingExcel ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              Export Excel
            </button>
            {canCreateExam && (
              <button
                type="button"
                onClick={() => setImportExcelOpen(true)}
                className="btn btn-secondary btn-sm"
              >
                <Upload className="h-3.5 w-3.5" /> Import Excel
              </button>
            )}
            <button type="button" onClick={openExamReconciliation} className="btn btn-secondary btn-sm">
              <ShieldCheck className="h-3.5 w-3.5" /> Reconciliation
            </button>
            <button
              type="button"
              onClick={() => {
                setBatchSubmitError(null);
                setBatchSubmissionId(`exam-sub-${Date.now()}-${Math.random().toString(36).slice(2)}`);
                setIsAddModalOpen(true);
              }}
              className="btn btn-primary btn-sm"
            >
              <Plus className="h-3.5 w-3.5" /> Schedule Exams
            </button>
          </>
        }
      />

      <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 min-[600px]:gap-4 min-[1200px]:grid-cols-4">
        <MetricTile label="Press Queue" value={`${queuedOrPrintingCount} papers`} hint={`${readyToInvoiceCount} delivered & ready`} icon={<Printer className="h-4 w-4" />} tone="amber" compact />
        <MetricTile label="Ready Billing" value={formatCurrency(readyClassRevenue, currency)} hint="Per-learner class value" icon={<FileText className="h-4 w-4" />} tone="blue" compact />
        <MetricTile label="Material Cost" value={formatCurrency(totalExamProfit.matSum, currency)} hint={`Across ${examPapers.length} papers`} icon={<BookOpen className="h-4 w-4" />} tone="amber" compact />
        <MetricTile label="Real Profit" value={formatCurrency(totalExamProfit.profit, currency)} hint={`${totalExamProfit.revSum > 0 ? ((totalExamProfit.profit / totalExamProfit.revSum) * 100).toFixed(1) : '0.0'}% gross margin`} icon={<TrendingUp className="h-4 w-4" />} tone="emerald" compact />
      </div>

      {hasMultipleSchoolsSelected && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-200">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>Multiple schools selected. Consolidated invoicing works for one school at a time.</span>
          </div>
          <button type="button" onClick={() => setSelectedPaperIds([])} className="text-xs font-semibold underline underline-offset-2">Clear selection</button>
        </div>
      )}

      <section className="surface overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-slate-200 px-4 py-3.5 dark:border-white/[0.08] min-[900px]:flex-row min-[900px]:items-center min-[900px]:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Examination Batches</h2>
              <span className="text-2xs font-medium text-slate-500 dark:text-slate-400">
                {schoolBatchSummaries.length} batch{schoolBatchSummaries.length === 1 ? '' : 'es'} · {classSummaries.length} class{classSummaries.length === 1 ? '' : 'es'}
              </span>
            </div>
            <p className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
              Open a school examination batch to inspect each class pack, complete class production with exact paper/toner actuals &amp; wastage, and generate the sales invoice.
            </p>
          </div>
        </div>

        <div className="space-y-2.5 border-b border-slate-200 bg-slate-50/60 px-4 py-2.5 dark:border-white/[0.08] dark:bg-white/[0.02]">
          <div className="flex flex-col gap-2 min-[900px]:flex-row min-[900px]:items-center min-[900px]:justify-between">
            <div className="flex flex-col gap-2 min-[600px]:flex-row min-[600px]:flex-wrap min-[600px]:items-center">
              <div className="relative w-full min-[600px]:w-[270px]">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Search school, class, subject, job..."
                  className="app-input h-9 min-[600px]:h-8 w-full pl-8 text-xs"
                />
              </div>
              <select
                value={selectedSchoolFilter}
                onChange={e => setSelectedSchoolFilter(e.target.value)}
                className="app-input h-9 min-[600px]:h-8 w-full min-[600px]:w-auto text-xs"
              >
                <option value="all">All schools ({customers.length})</option>
                {customers.map(c => <option key={c.id} value={c.id}>{c.companyName}</option>)}
              </select>
              {selectedSchoolFilter !== 'all' && (
                <button type="button" onClick={() => handleSelectReadyForSchool(selectedSchoolFilter)} className="btn btn-secondary btn-sm w-full min-[600px]:w-auto">
                  Select ready papers
                </button>
              )}
            </div>
            <div className="text-2xs font-medium text-slate-500 dark:text-slate-400">
              {filteredPapers.length} paper{filteredPapers.length === 1 ? '' : 's'} · {classSummaries.length} class group{classSummaries.length === 1 ? '' : 's'}
            </div>
          </div>

          <div className="flex flex-nowrap items-center gap-1 overflow-x-auto border-t border-slate-200/70 pt-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden min-[900px]:flex-wrap dark:border-white/[0.06]">
            {statusTabs.map(tab => (
              <button
                type="button"
                key={tab.id}
                onClick={() => setStatusFilter(tab.id)}
                aria-pressed={statusFilter === tab.id}
                className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-2xs font-medium transition ${
                  statusFilter === tab.id
                    ? 'bg-slate-900 text-white shadow-xs dark:bg-brand-500 dark:text-white'
                    : 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/[0.06] dark:hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
        {isMobileLayout ? (
          <div className="record-card-list p-3">
            {schoolBatchSummaries.length === 0 ? (
              <div className="px-4 py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                No examination batches match the current filters.
              </div>
            ) : (
              schoolBatchSummaries.map(batch => {
                const margin = batch.totalBilling > 0 ? (batch.totalProfit / batch.totalBilling) * 100 : 0;
                return (
                  <MobileRecordCard
                    key={batch.key}
                    title={batch.schoolName}
                    subtitle={batch.assessmentName}
                    badge={
                      <span className="rounded-md bg-brand-50 px-2 py-0.5 font-mono text-2xs font-semibold text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
                        {batch.classes.length} class{batch.classes.length === 1 ? '' : 'es'}
                      </span>
                    }
                    amount={formatCurrency(batch.totalBilling, currency)}
                    amountLabel="Billing"
                    fields={[
                      {
                        label: 'Classes',
                        value: batch.classes.map(c => c.className).join(', '),
                        fullWidth: true,
                      },
                      {
                        label: 'Subjects / Volume',
                        value: `${batch.papers.length} subj · ${batch.totalPages.toLocaleString()} pp · ${batch.totalSheets.toLocaleString()} shts`,
                        mono: true,
                      },
                      {
                        label: 'Learners',
                        value: batch.totalLearners.toLocaleString(),
                        mono: true,
                      },
                      {
                        label: 'Material Cost',
                        value: formatCurrency(batch.totalMaterialCost, currency),
                        mono: true,
                      },
                      {
                        label: 'Profit',
                        value: `${formatCurrency(batch.totalProfit, currency)} (${margin.toFixed(1)}%)`,
                        mono: true,
                      },
                    ]}
                    onClick={() => {
                      setSelectedSchoolBatchKey(batch.key);
                      setSelectedClassQueueKey(batch.classes[0]?.key ?? null);
                    }}
                    footerMeta={`Paper ${formatCurrency(batch.totalPaperCost, currency)} · Toner ${formatCurrency(batch.totalTonerCost, currency)}`}
                    actions={
                      <span className="inline-flex items-center gap-1 text-2xs font-semibold text-brand-600 dark:text-brand-300">
                        Open batch <ChevronRight className="h-3.5 w-3.5" />
                      </span>
                    }
                  />
                );
              })
            )}
          </div>
        ) : (
        <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th className="text-left">School / Assessment</th>
                    <th className="text-left">Classes</th>
                    <th className="text-right">Subjects / Papers</th>
                    <th className="hidden min-[900px]:table-cell text-right">Learners</th>
                    <th className="text-right">Billing</th>
                    <th className="hidden min-[900px]:table-cell text-right">Material</th>
                    <th className="text-right">Profit</th>
                    <th className="text-right"> </th>
                  </tr>
                </thead>
                <tbody>
                  {schoolBatchSummaries.map(batch => {
                    const margin = batch.totalBilling > 0 ? (batch.totalProfit / batch.totalBilling) * 100 : 0;
                    return (
                      <tr
                        key={batch.key}
                        role="button"
                        tabIndex={0}
                        aria-label={`Open ${batch.schoolName} examination batch`}
                        title="Open this school's examination batch classes"
                        onClick={() => {
                          setSelectedSchoolBatchKey(batch.key);
                          setSelectedClassQueueKey(batch.classes[0]?.key ?? null);
                        }}
                        onKeyDown={event => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            setSelectedSchoolBatchKey(batch.key);
                            setSelectedClassQueueKey(batch.classes[0]?.key ?? null);
                          }
                        }}
                        className="cursor-pointer transition hover:bg-slate-50/80 focus:outline-none focus-visible:bg-slate-50 dark:hover:bg-white/[0.03] dark:focus-visible:bg-white/[0.04]"
                      >
                        <td className="align-top">
                          <div className="font-semibold text-slate-900 dark:text-white">{batch.schoolName}</div>
                          <div className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">{batch.assessmentName}</div>
                        </td>
                        <td className="align-top">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="rounded-md bg-brand-50 px-2 py-0.5 font-mono text-2xs font-semibold text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
                              {batch.classes.length} class{batch.classes.length === 1 ? '' : 'es'}
                            </span>
                            <span className="max-w-[260px] truncate text-2xs text-slate-500 dark:text-slate-400" title={batch.classes.map(c => c.className).join(', ')}>
                              {batch.classes.map(c => c.className).join(', ')}
                            </span>
                          </div>
                        </td>
                        <td className="align-top text-right whitespace-nowrap">
                          <div className="font-mono text-xs font-medium text-slate-800 dark:text-slate-100">
                            {batch.papers.length} subject{batch.papers.length === 1 ? '' : 's'}
                          </div>
                          <div className="mt-0.5 text-2xs text-slate-400">
                            {batch.totalPages.toLocaleString()} pp · {batch.totalSheets.toLocaleString()} shts
                          </div>
                        </td>
                        <td className="hidden min-[900px]:table-cell align-top text-right font-mono text-xs text-slate-700 dark:text-slate-200 whitespace-nowrap">
                          {batch.totalLearners.toLocaleString()}
                        </td>
                        <td className="align-top text-right font-mono font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                          {formatCurrency(batch.totalBilling, currency)}
                        </td>
                        <td className="hidden min-[900px]:table-cell align-top text-right whitespace-nowrap">
                          <div className="font-mono text-xs text-amber-700 dark:text-amber-300">{formatCurrency(batch.totalMaterialCost, currency)}</div>
                          <div className="mt-0.5 text-2xs text-slate-400">P:{formatCurrency(batch.totalPaperCost, currency)} · T:{formatCurrency(batch.totalTonerCost, currency)}</div>
                        </td>
                        <td className="align-top text-right whitespace-nowrap">
                          <div className={`font-mono font-semibold ${batch.totalProfit >= 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`}>
                            {formatCurrency(batch.totalProfit, currency)}
                          </div>
                          <div className="mt-0.5 text-2xs text-slate-400">{margin.toFixed(1)}%</div>
                        </td>
                        <td className="align-middle text-right text-slate-400">
                          <ChevronRight className="inline-block h-4 w-4" />
                        </td>
                      </tr>
                    );
                  })}
                  {schoolBatchSummaries.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-5 py-12 text-center text-sm text-slate-500 dark:text-slate-400">
                        No examination batches match the current filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
        )}
          </section>
        </>
      )}

      {selectedSchoolBatch && (() => {
        const batchSchool = customers.find(c => c.id === selectedSchoolBatch.schoolCustomerId);
        const batchMargin = selectedSchoolBatch.totalBilling > 0
          ? (selectedSchoolBatch.totalProfit / selectedSchoolBatch.totalBilling) * 100
          : 0;
        const activeBatchPapers = selectedSchoolBatch.papers.filter(
          p => !['cancelled', 'reprinted'].includes(p.status)
        );
        const uninvoicedReadyPapers = activeBatchPapers.filter(p =>
          INVOICE_READY_STATUSES.includes(p.status)
        );
        const uninvoicedActivePapers = activeBatchPapers.filter(p => p.status !== 'invoiced');
        const completedClassesCount = selectedSchoolBatch.classes.filter(
          c => c.allCompleted && !c.hasPendingProduction
        ).length;
        const allClassesCompleted =
          uninvoicedActivePapers.length > 0 &&
          selectedSchoolBatch.classes.length > 0 &&
          completedClassesCount === selectedSchoolBatch.classes.length;
        const allBatchInvoiced = activeBatchPapers.length > 0 && uninvoicedActivePapers.length === 0;
        const activeClass = selectedClassQueue;
        const activeClassPapers = activeClass?.papers ?? [];
        const activeClassMargin = activeClass && activeClass.classRevenue > 0
          ? (activeClass.realProfit / activeClass.classRevenue) * 100
          : 0;

        return (
          <div className="space-y-4">
            {/* Top School Examination Batch Header Card */}
            <div className="surface p-4 min-[600px]:p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedSchoolBatchKey(null);
                      setSelectedClassQueueKey(null);
                    }}
                    className="btn btn-secondary btn-sm"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Back to Examinations</span>
                  </button>
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <span>School Examination Batch</span>
                      <span>·</span>
                      <span>{selectedSchoolBatch.classes.length} Class{selectedSchoolBatch.classes.length === 1 ? '' : 'es'}</span>
                      <span>·</span>
                      <span>{completedClassesCount}/{selectedSchoolBatch.classes.length} Completed</span>
                      <span>·</span>
                      <span className="font-mono">{selectedSchoolBatch.totalLearners.toLocaleString()} Learners</span>
                    </div>
                    <h2 className="mt-1 text-lg min-[600px]:text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                      {selectedSchoolBatch.schoolName}
                    </h2>
                    <p className="mt-0.5 text-caption text-slate-500 dark:text-slate-400">
                      {selectedSchoolBatch.assessmentName}
                      {batchSchool?.phone ? ` · ${batchSchool.phone}` : ''}
                      {batchSchool?.email ? ` · ${batchSchool.email}` : ''}
                    </p>
                  </div>
                </div>

                <div className="flex flex-col items-end gap-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSendBatchOpen(true)}
                      className="btn btn-secondary btn-sm"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>Send Batch</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openExamSheetPreview(selectedSchoolBatch.papers)}
                      className="btn btn-secondary btn-sm"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span>Preview Sheet</span>
                    </button>
                    {allBatchInvoiced ? (
                      <button
                        type="button"
                        onClick={() =>
                          openLinkedInvoicePreview(
                            activeBatchPapers.find(p => p.backendInvoiceId || p.invoiceId) ||
                              activeBatchPapers[0]
                          )
                        }
                        className="btn btn-primary btn-sm"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        <span>Preview Sales Invoice</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={!allClassesCompleted}
                        onClick={() =>
                          handleOpenConsolidatedReview(uninvoicedReadyPapers.map(p => p.id))
                        }
                        title={
                          allClassesCompleted
                            ? 'Convert this completed batch into a sales invoice'
                            : 'Complete production for all classes before generating a sales invoice'
                        }
                        className="btn btn-primary btn-sm disabled:opacity-50"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        <span>Generate Sales Invoice</span>
                      </button>
                    )}
                  </div>
                  {!allBatchInvoiced && !allClassesCompleted && (
                    <span className="text-2xs text-slate-500 dark:text-slate-400">
                      Complete production for all classes ({completedClassesCount}/{selectedSchoolBatch.classes.length}) to convert this batch into a sales invoice.
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Two-Column Master-Detail: Left = Classes list, Right = Selected class preview & production details */}
            <div className="grid grid-cols-1 gap-4 min-[900px]:grid-cols-12">
              {/* Left Column: Classes in this School Batch */}
              <div className="min-[900px]:col-span-5 space-y-4">
                <section className="surface overflow-hidden">
                  <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-white/[0.08]">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Classes ({selectedSchoolBatch.classes.length})
                      </h3>
                      <p className="text-2xs text-slate-500 dark:text-slate-400">
                        Select a class to view its pack estimate or complete production.
                      </p>
                    </div>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                    {selectedSchoolBatch.classes.map(cls => {
                      const isActive = activeClass?.key === cls.key;
                      return (
                        <div
                          key={cls.key}
                          role="button"
                          tabIndex={0}
                          onClick={() => setSelectedClassQueueKey(cls.key)}
                          onKeyDown={event => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              setSelectedClassQueueKey(cls.key);
                            }
                          }}
                          className={`flex cursor-pointer items-center justify-between gap-3 px-4 py-3 transition ${
                            isActive
                              ? 'border-l-[3px] border-l-brand-600 bg-brand-50/70 dark:bg-brand-500/10'
                              : 'border-l-[3px] border-l-transparent hover:bg-slate-50 dark:hover:bg-white/[0.03]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-slate-900 dark:text-white truncate">
                                {cls.className}
                              </span>
                              {cls.allInvoiced ? (
                                <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-semibold text-teal-700 dark:bg-teal-500/15 dark:text-teal-300">
                                  Invoiced
                                </span>
                              ) : cls.allCompleted && !cls.hasPendingProduction ? (
                                <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                                  Completed
                                </span>
                              ) : (
                                <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                                  Pending
                                </span>
                              )}
                            </div>
                            <div className="mt-1 text-2xs text-slate-500 dark:text-slate-400 font-mono">
                              {cls.learnersCount} learners × {formatCurrency(cls.pricePerLearner, currency)} · {cls.estPackPages.toLocaleString()} est. pack pp ({cls.totalPages} pp/lrnr)
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <div className="text-right">
                              <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                                {formatCurrency(cls.classRevenue, currency)}
                              </div>
                              <div className="text-2xs font-mono text-slate-400">
                                {cls.totalSheets.toLocaleString()} shts
                              </div>
                            </div>
                            {cls.hasPendingProduction && canCompleteProduction && (
                              <button
                                type="button"
                                onClick={e => {
                                  e.stopPropagation();
                                  setSelectedClassQueueKey(cls.key);
                                  openCompleteProductionModal(cls);
                                }}
                                className="btn btn-primary btn-xs whitespace-nowrap"
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                <span>Complete</span>
                              </button>
                            )}
                            <div onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                              {renderClassActions(cls)}
                            </div>
                            <ChevronRight
                              className={`h-4 w-4 transition ${
                                isActive ? 'text-brand-600 dark:text-brand-400' : 'text-slate-300 dark:text-slate-600'
                              }`}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {/* Batch Totals Footer */}
                  <div className="border-t border-slate-200 bg-slate-50/70 px-4 py-3 text-caption dark:border-white/[0.08] dark:bg-white/[0.02]">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                        <span>Total Batch Billing</span>
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">
                          {formatCurrency(selectedSchoolBatch.totalBilling, currency)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                        <span>Total Material Cost</span>
                        <span className="font-mono text-amber-700 dark:text-amber-300">
                          {formatCurrency(selectedSchoolBatch.totalMaterialCost, currency)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between border-t border-slate-200 pt-1.5 font-semibold dark:border-white/10">
                        <span className="text-slate-900 dark:text-white">Batch Profit ({batchMargin.toFixed(1)}%)</span>
                        <span className={`font-mono ${selectedSchoolBatch.totalProfit >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                          {formatCurrency(selectedSchoolBatch.totalProfit, currency)}
                        </span>
                      </div>
                    </div>
                  </div>
                </section>
              </div>

              {/* Right Column: Class Preview, Est. Pages per Class Pack & Papers */}
              <div className="min-[900px]:col-span-7 space-y-4">
                {activeClass ? (
                  <section className="surface overflow-hidden">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-white/[0.08]">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                            {activeClass.className} — Class Preview
                          </h3>
                          <span className="rounded-md bg-brand-50 px-2 py-0.5 font-mono text-2xs font-semibold text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
                            {activeClass.estPackPages.toLocaleString()} est. pages / pack
                          </span>
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-2xs font-medium text-slate-700 dark:bg-white/10 dark:text-slate-200">
                            {activeClass.totalPages} pp/learner
                          </span>
                        </div>
                        <p className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
                          {activeClass.learnersCount} learners @ {formatCurrency(activeClass.pricePerLearner, currency)}/learner · Est. {activeClass.estSheetsPerLearner} shts/learner
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openExamSheetPreview(activeClassPapers)}
                          className="btn btn-secondary btn-sm"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>Preview Class</span>
                        </button>
                        {activeClass.hasPendingProduction && canCompleteProduction && (
                          <button
                            type="button"
                            onClick={() => openCompleteProductionModal(activeClass)}
                            className="btn btn-primary btn-sm"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Complete Production</span>
                          </button>
                        )}
                        {selectedPapers.length > 0 && (
                          <button
                            type="button"
                            onClick={() => handleOpenConsolidatedReview()}
                            disabled={hasMultipleSchoolsSelected}
                            className="btn btn-secondary btn-sm disabled:opacity-50"
                          >
                            <FileText className="h-3.5 w-3.5" />
                            <span>Invoice Selected ({selectedPapers.length})</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Class Pack Estimate & Actuals Strip */}
                    <div className="grid grid-cols-2 gap-2.5 border-b border-slate-200 bg-slate-50/60 px-4 py-3 min-[600px]:grid-cols-4 dark:border-white/[0.08] dark:bg-white/[0.02]">
                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Est. Pages / Pack
                        </div>
                        <div className="mt-0.5 font-mono text-sm font-bold text-slate-900 dark:text-white">
                          {activeClass.estPackPages.toLocaleString()} pp
                        </div>
                        <div className="text-2xs font-mono text-slate-400">
                          {activeClass.totalPages} pp × {activeClass.learnersCount} learners
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Sheets / Learner
                        </div>
                        <div className="mt-0.5 font-mono text-sm font-bold text-slate-900 dark:text-white">
                          {(activeClass.actualSheetsPerLearner ?? activeClass.estSheetsPerLearner).toLocaleString()} shts
                        </div>
                        <div className="text-2xs font-mono text-slate-400">
                          {activeClass.actualSheetsPerLearner != null ? 'Actual recorded' : 'Estimated'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Pages / Learner
                        </div>
                        <div className="mt-0.5 font-mono text-sm font-bold text-slate-900 dark:text-white">
                          {(activeClass.actualPagesPerLearner ?? activeClass.totalPages).toLocaleString()} pp
                        </div>
                        <div className="text-2xs font-mono text-slate-400">
                          {activeClass.actualPagesPerLearner != null ? 'Actual recorded' : 'Estimated'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Wastage Recorded
                        </div>
                        <div className="mt-0.5 font-mono text-sm font-bold text-amber-700 dark:text-amber-300">
                          {activeClass.totalWasteSheets.toLocaleString()} sh · {activeClass.totalWastePages.toLocaleString()} pp
                        </div>
                        <div className="text-2xs font-mono text-slate-400">
                          Paper · Printed pages
                        </div>
                      </div>
                    </div>

                    {isMobileLayout ? (
                      <div className="record-card-list p-3">
                        {activeClassPapers.length === 0 ? (
                          <div className="px-4 py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                            No subjects in this class.
                          </div>
                        ) : (
                          activeClassPapers.map(paper => {
                            const isSelected = selectedPaperIds.includes(paper.id);
                            const canSelect = INVOICE_READY_STATUSES.includes(paper.status);
                            return (
                              <MobileRecordCard
                                key={paper.id}
                                recordId={`exam-${paper.id}`}
                                title={paper.subjectName}
                                subtitle={
                                  <span onClick={e => e.stopPropagation()} className="inline-flex flex-wrap items-center gap-1.5">
                                    <RecordNumberLink
                                      number={paper.jobNumber}
                                      title={`View timeline for ${paper.jobNumber}`}
                                      onClick={() => {
                                        setHighlightedPaperId(String(paper.id));
                                        void openExamTimeline(paper);
                                      }}
                                    />
                                    <span>· {paper.paperSize} · {paper.printSide}</span>
                                  </span>
                                }
                                badge={paperStatusPill(paper)}
                                amount={formatCurrency(paper.materialCost, currency)}
                                amountLabel="Material Cost"
                                selected={isSelected}
                                onToggleSelect={canSelect ? () => togglePaperSelection(paper) : undefined}
                                selectLabel={`Select ${paper.jobNumber} for invoice`}
                                fields={[
                                  { label: 'Pages', value: `${paper.pages} ${paper.pages === 1 ? 'page' : 'pages'}`, mono: true },
                                  { label: 'Copies', value: `${paper.copies} copies`, mono: true },
                                  { label: 'Sheets / Imp', value: `${paper.sheetsUsed.toLocaleString()} sh · ${paper.impressionsUsed.toLocaleString()} imp`, mono: true, fullWidth: true },
                                ]}
                                onClick={() => {
                                  setHighlightedPaperId(null);
                                  setDetailPaper(paper);
                                }}
                                actions={renderPaperActions(paper)}
                              />
                            );
                          })
                        )}
                      </div>
                    ) : (
                    <div className="overflow-x-auto">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th className="text-center">Sel</th>
                            <th className="text-left">Subject</th>
                            <th className="text-right">Pages</th>
                            <th className="text-right">Copies / Sheets</th>
                            <th className="text-right">Cost</th>
                            <th className="text-left">Status</th>
                            <th className="text-right"> </th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeClassPapers.map(paper => {
                            const isSelected = selectedPaperIds.includes(paper.id);
                            const canSelect = INVOICE_READY_STATUSES.includes(paper.status);
                            const isHighlighted = highlightedPaperId === String(paper.id);
                            return (
                              <tr
                                key={paper.id}
                                data-record-id={`exam-${paper.id}`}
                                data-highlighted={isHighlighted ? 'true' : undefined}
                                onClick={() => {
                                  setHighlightedPaperId(null);
                                  setDetailPaper(paper);
                                }}
                                className={`cursor-pointer transition hover:bg-slate-50/80 dark:hover:bg-white/[0.03] ${
                                  isHighlighted
                                    ? 'bg-brand-50/95 dark:bg-brand-900/35 ring-2 ring-inset ring-brand-500/80 dark:ring-brand-400/80'
                                    : isSelected
                                    ? 'bg-teal-50/40 dark:bg-teal-500/[0.06]'
                                    : ''
                                }`}
                              >
                                <td className="text-center" onClick={e => e.stopPropagation()}>
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    disabled={!canSelect}
                                    onChange={() => togglePaperSelection(paper)}
                                    className="h-4 w-4 rounded border-slate-300 text-teal-600 disabled:opacity-30"
                                    title={canSelect ? 'Select for consolidated school invoice' : 'Completed or delivered papers only can be invoiced'}
                                  />
                                </td>
                                <td>
                                  <div className="font-semibold text-slate-900 dark:text-white">{paper.subjectName}</div>
                                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-2xs text-slate-400">
                                    <span onClick={e => e.stopPropagation()}>
                                      <RecordNumberLink
                                        number={paper.jobNumber}
                                        title={`View timeline for ${paper.jobNumber}`}
                                        onClick={() => {
                                          setHighlightedPaperId(String(paper.id));
                                          void openExamTimeline(paper);
                                        }}
                                      />
                                    </span>
                                    <span>·</span>
                                    <span>{paper.paperSize} · {paper.printSide}</span>
                                  </div>
                                </td>
                                <td className="text-right whitespace-nowrap">
                                  <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs font-bold tabular-nums text-slate-900 dark:bg-white/10 dark:text-white">
                                    {paper.pages} {paper.pages === 1 ? 'page' : 'pages'}
                                  </span>
                                </td>
                                <td className="text-right font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                  <div>{paper.copies} copies</div>
                                  <div className="text-2xs text-slate-400">{paper.sheetsUsed.toLocaleString()} shts · {paper.impressionsUsed.toLocaleString()} imp</div>
                                </td>
                                <td className="text-right font-mono text-xs font-semibold text-amber-700 dark:text-amber-300 whitespace-nowrap">
                                  {formatCurrency(paper.materialCost, currency)}
                                </td>
                                <td>{paperStatusPill(paper)}</td>
                                <td className="text-right" onClick={e => e.stopPropagation()}>
                                  {renderPaperActions(paper)}
                                </td>
                              </tr>
                            );
                          })}
                          {activeClassPapers.length === 0 && (
                            <tr>
                              <td colSpan={7} className="px-5 py-12 text-center text-sm text-slate-500 dark:text-slate-400">
                                No subjects in this class.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/70 px-4 py-3 text-caption dark:border-white/[0.08] dark:bg-white/[0.02]">
                      <div className="flex flex-wrap items-center gap-3 text-2xs text-slate-600 dark:text-slate-300 font-mono">
                        <span><strong>{activeClassPapers.length}</strong> subject{activeClassPapers.length === 1 ? '' : 's'}</span>
                        <span>·</span>
                        <span><strong>{activeClass.estPackPages.toLocaleString()}</strong> est. pack pages</span>
                        <span>·</span>
                        <span><strong>{activeClass.totalSheets.toLocaleString()}</strong> sheets</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-4 text-xs font-mono">
                        <span className="text-slate-600 dark:text-slate-300">
                          Billing: <strong className="text-slate-900 dark:text-white">{formatCurrency(activeClass.classRevenue, currency)}</strong>
                        </span>
                        <span className="text-slate-600 dark:text-slate-300">
                          Material: <strong className="text-amber-700 dark:text-amber-300">{formatCurrency(activeClass.totalMaterialCost, currency)}</strong>
                        </span>
                        <span className={activeClass.realProfit >= 0 ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : 'text-rose-600 dark:text-rose-400 font-semibold'}>
                          Profit: {formatCurrency(activeClass.realProfit, currency)} ({activeClassMargin.toFixed(1)}%)
                        </span>
                      </div>
                    </div>
                  </section>
                ) : (
                  <section className="surface flex min-h-[260px] items-center justify-center p-8 text-center text-caption text-slate-500 dark:text-slate-400">
                    Select a class on the left to preview its pages per class pack and complete production.
                  </section>
                )}
              </div>
            </div>

            <SendDocumentModal
              open={sendBatchOpen}
              onClose={() => setSendBatchOpen(false)}
              document={{
                documentType: 'Examination Batch',
                documentNumber: selectedSchoolBatch.assessmentName,
                title: `${selectedSchoolBatch.schoolName} — ${selectedSchoolBatch.assessmentName}`,
                documentKind: 'exam_batch',
                customerId: batchSchool?.id,
                sourceModule: 'exam_batch_summary',
                recipientName: batchSchool?.companyName || selectedSchoolBatch.schoolName,
                recipientEmail: batchSchool?.email || '',
                recipientPhone: batchSchool?.phone || '',
                amountLabel: formatCurrency(selectedSchoolBatch.totalBilling, currency),
                statusLabel: `${selectedSchoolBatch.classes.length} classes · ${selectedSchoolBatch.papers.length} subjects`,
                summaryText: `School: ${selectedSchoolBatch.schoolName}\nAssessment: ${selectedSchoolBatch.assessmentName}\nClasses (${selectedSchoolBatch.classes.length}): ${selectedSchoolBatch.classes.map(c => `${c.className} (${c.papers.length} subjects, ${c.totalPages}pp)`).join(', ')}\nTotal Billing: ${formatCurrency(selectedSchoolBatch.totalBilling, currency)}`,
              }}
            />
          </div>
        );
      })()}

      {/* Add Multi-Class / Multi-Subject Examination Batch Modal */}
      <ModalShell open={isAddModalOpen} onClose={() => setIsAddModalOpen(false)} size="5xl" titleId="exam-planner-title">
        <ModalHeader
          titleId="exam-planner-title"
          title="Examination Batch Planner"
          subtitle="Queue class papers with automatic sheet, impression, paper and toner costing"
          icon={<BookOpen className="h-4 w-4" />}
          tone="brand"
          onClose={() => setIsAddModalOpen(false)}
        />
        <form id="exam-batch-form" onSubmit={handleSubmitExamBatch} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {batchSubmitError && (
              <div role="alert" className="mb-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{batchSubmitError}</span>
              </div>
            )}
            <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-[minmax(0,1fr)_272px]">
              {/* Left column: setup, stock & class/subject paper rows */}
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
                  <div>
                    <label htmlFor="exam-school" className="app-label">School customer *</label>
                    <select id="exam-school" value={schoolCustomerId} onChange={e => setSchoolCustomerId(e.target.value)} className="app-input" required>
                      {customers.map(c => <option key={c.id} value={c.id}>{c.companyName}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="exam-assessment" className="app-label">Assessment / term *</label>
                    <input id="exam-assessment" type="text" value={assessmentName} onChange={e => setAssessmentName(e.target.value)} placeholder="e.g. Term 2 End-of-Term Exams" className="app-input" required />
                  </div>
                  <div>
                    <label htmlFor="exam-prod-date" className="app-label">Production date *</label>
                    <input id="exam-prod-date" type="date" value={productionDate} onChange={e => setProductionDate(e.target.value)} className="app-input app-input-mono" required />
                  </div>
                </div>

                <CustomerBranchSelect
                  id="exam-school-branch"
                  label="School Branch / Campus"
                  branches={examCustomerBranches}
                  value={examBranchId}
                  onChange={setExamBranchId}
                  loading={examBranchesLoading}
                />

                <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
                  <div>
                    <span className="app-label">Paper size</span>
                    <div className="mt-1 grid grid-cols-4 gap-1">
                      {(['A4', 'A3', 'B5', 'Letter'] as const).map(sz => (
                        <button
                          key={sz}
                          type="button"
                          onClick={() => setPaperSize(sz)}
                          className={`rounded-lg px-2 py-2 text-2xs font-semibold transition ${
                            paperSize === sz
                              ? 'bg-brand-600 text-white shadow-sm'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
                          }`}
                        >
                          {sz}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <span className="app-label">Print side</span>
                    <div className="mt-1 grid grid-cols-2 gap-1.5">
                      {(['Duplex', 'Single-Sided'] as const).map(side => (
                        <button
                          key={side}
                          type="button"
                          onClick={() => setPrintSide(side)}
                          className={`rounded-lg px-2.5 py-2 text-2xs font-semibold transition ${
                            printSide === side
                              ? 'bg-brand-600 text-white shadow-sm'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
                          }`}
                        >
                          {side}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label htmlFor="exam-service-item" className="app-label">Billing service item</label>
                    <select id="exam-service-item" value={printingItemId} onChange={e => setPrintingItemId(e.target.value)} className="app-input">
                      <option value="">-- Optional --</option>
                      {printServiceItems.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
                  <div>
                    <label htmlFor="exam-raw-paper" className="app-label">Raw paper ({currencySymbol}{paperUnitCost.toFixed(4)}/sh)</label>
                    <select id="exam-raw-paper" value={rawPaperItemId} onChange={e => setRawPaperItemId(e.target.value)} className="app-input">
                      <option value="">-- None --</option>
                      {rawMaterials.map(rm => <option key={rm.id} value={rm.id}>{rm.sku} · {rm.name} ({rm.onHand} {rm.purchaseUnit || 'Units'})</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="exam-raw-toner" className="app-label">Raw toner ({currencySymbol}{tonerUnitCost.toFixed(4)}/imp)</label>
                    <select id="exam-raw-toner" value={rawTonerItemId} onChange={e => setRawTonerItemId(e.target.value)} className="app-input">
                      <option value="">-- None --</option>
                      {rawMaterials.map(rm => <option key={rm.id} value={rm.id}>{rm.sku} · {rm.name} ({rm.onHand} {rm.purchaseUnit || 'Units'})</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="exam-notes" className="app-label">Production instructions</label>
                    <input id="exam-notes" type="text" value={notes} onChange={e => setNotes(e.target.value)} placeholder="Sealing, packaging, answer sheets…" className="app-input" />
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="modal-section-title !mb-0">Class Examination Packs</span>
                    <span className="font-mono text-2xs text-slate-500">
                      {batchRows.length} class{batchRows.length === 1 ? '' : 'es'} · {batchPreview.totalLearners.toLocaleString()} learners
                    </span>
                  </div>
                  <div className="surface overflow-hidden">
                    {isMobileLayout ? (
                      <div className="divide-y divide-slate-200 dark:divide-white/10">
                        {batchRows.map((row, idx) => {
                          const learners = Math.max(1, Number(row.learnersCount) || 1);
                          const sheetsPerLrnr = Math.max(1, Number(row.sheetsPerLearner) || 1);
                          const pagesPerLrnr = Math.max(1, Number(row.printedPagesPerLearner) || 1);
                          const totalRowSheets = learners * sheetsPerLrnr;
                          const totalRowImps = learners * pagesPerLrnr;
                          const rowMatCost = totalRowSheets * paperUnitCost + totalRowImps * tonerUnitCost;
                          const rowCps = totalRowSheets > 0 ? rowMatCost / totalRowSheets : 0;
                          const isDuplicate = duplicateClassNames.has(row.className.trim().toLowerCase());
                          return (
                            <div key={idx} className={`space-y-2.5 p-3 ${isDuplicate ? 'bg-amber-50/50 dark:bg-amber-500/5' : ''}`}>
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-2xs font-bold uppercase tracking-wider text-slate-500">
                                  Class Pack #{idx + 1}
                                </span>
                                {batchRows.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => setBatchRows(prev => prev.filter((_, i) => i !== idx))}
                                    aria-label={`Remove class row ${idx + 1}`}
                                    className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-500 dark:hover:bg-rose-500/10"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                              <div>
                                <label className="app-label">Class name</label>
                                <input
                                  type="text"
                                  value={row.className}
                                  onChange={e => handleUpdateBatchRow(idx, 'className', e.target.value)}
                                  placeholder="e.g. Form 3"
                                  aria-label={`Class row ${idx + 1}`}
                                  className={`app-input min-w-0 text-xs ${isDuplicate ? '!border-amber-400' : ''}`}
                                  required
                                />
                              </div>
                              <div className="grid grid-cols-2 gap-2">
                                <div>
                                  <label className="app-label">Learners</label>
                                  <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={row.learnersCount}
                                    onChange={e => handleUpdateBatchRow(idx, 'learnersCount', Math.max(1, parseInt(e.target.value, 10) || 1))}
                                    aria-label={`Number of learners row ${idx + 1}`}
                                    className="app-input app-input-mono min-w-0 text-right text-xs tabular-nums"
                                    required
                                  />
                                </div>
                                <div>
                                  <label className="app-label">Rate / Lrnr ({currencySymbol})</label>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={row.pricePerLearner}
                                    onChange={e => handleUpdateBatchRow(idx, 'pricePerLearner', Math.max(0, parseFloat(e.target.value) || 0))}
                                    aria-label={`Rate per learner row ${idx + 1}`}
                                    className="app-input app-input-mono min-w-0 text-right text-xs tabular-nums"
                                    required
                                  />
                                </div>
                                <div>
                                  <label className="app-label">Sheets / Lrnr</label>
                                  <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={row.sheetsPerLearner}
                                    onChange={e => handleUpdateBatchRow(idx, 'sheetsPerLearner', Math.max(1, parseInt(e.target.value, 10) || 1))}
                                    aria-label={`Sheets per learner row ${idx + 1}`}
                                    className="app-input app-input-mono min-w-0 text-right text-xs tabular-nums"
                                    required
                                  />
                                </div>
                                <div>
                                  <label className="app-label">Pages / Lrnr</label>
                                  <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={row.printedPagesPerLearner}
                                    onChange={e => handleUpdateBatchRow(idx, 'printedPagesPerLearner', Math.max(1, parseInt(e.target.value, 10) || 1))}
                                    aria-label={`Printed pages per learner row ${idx + 1}`}
                                    className="app-input app-input-mono min-w-0 text-right text-xs tabular-nums"
                                    required
                                  />
                                </div>
                              </div>
                              <div className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5 font-mono text-2xs dark:bg-white/[0.04]">
                                <span className="text-slate-500">CPS {currencySymbol}{rowCps.toFixed(4)} ({totalRowSheets.toLocaleString()} sh)</span>
                                <span className="font-semibold text-amber-700 dark:text-amber-300">{formatCurrency(rowMatCost, currency)}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                    <div className="overflow-x-auto">
                      <table className="data-table data-table-compact min-w-[740px] table-fixed">
                        <thead>
                          <tr>
                            <th className="w-[26%]">Class</th>
                            <th className="text-right w-[10%]">Learners</th>
                            <th className="text-right w-[13%]">Rate / Lrnr ({currencySymbol})</th>
                            <th className="text-right w-[12%]">Sheets / Lrnr</th>
                            <th className="text-right w-[13%]">Printed Pgs / Lrnr</th>
                            <th className="text-right w-[11%]" title="Auto-calculated Cost Per Sheet (Total material cost ÷ Total sheets)">CPS</th>
                            <th className="text-right w-[11%]">Cost</th>
                            <th className="w-[4%]" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                          {batchRows.map((row, idx) => {
                            const learners = Math.max(1, Number(row.learnersCount) || 1);
                            const sheetsPerLrnr = Math.max(1, Number(row.sheetsPerLearner) || 1);
                            const pagesPerLrnr = Math.max(1, Number(row.printedPagesPerLearner) || 1);
                            const totalRowSheets = learners * sheetsPerLrnr;
                            const totalRowImps = learners * pagesPerLrnr;
                            const rowMatCost = totalRowSheets * paperUnitCost + totalRowImps * tonerUnitCost;
                            const rowCps = totalRowSheets > 0 ? rowMatCost / totalRowSheets : 0;
                            const isDuplicate = duplicateClassNames.has(row.className.trim().toLowerCase());
                            return (
                              <tr key={idx} className={isDuplicate ? 'bg-amber-50/50 dark:bg-amber-500/5' : ''}>
                                <td>
                                  <input
                                    type="text"
                                    value={row.className}
                                    onChange={e => handleUpdateBatchRow(idx, 'className', e.target.value)}
                                    placeholder="e.g. Form 3"
                                    aria-label={`Class row ${idx + 1}`}
                                    className={`app-input min-w-0 !px-2.5 !py-1.5 text-xs ${isDuplicate ? '!border-amber-400' : ''}`}
                                    required
                                  />
                                </td>
                                <td>
                                  <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={row.learnersCount}
                                    onChange={e => handleUpdateBatchRow(idx, 'learnersCount', Math.max(1, parseInt(e.target.value, 10) || 1))}
                                    aria-label={`Number of learners row ${idx + 1}`}
                                    className="app-input app-input-mono min-w-0 !px-2 !py-1.5 text-right text-xs tabular-nums"
                                    required
                                  />
                                </td>
                                <td>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={row.pricePerLearner}
                                    onChange={e => handleUpdateBatchRow(idx, 'pricePerLearner', Math.max(0, parseFloat(e.target.value) || 0))}
                                    aria-label={`Rate per learner row ${idx + 1}`}
                                    className="app-input app-input-mono min-w-0 !px-2 !py-1.5 text-right text-xs tabular-nums"
                                    required
                                  />
                                </td>
                                <td>
                                  <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={row.sheetsPerLearner}
                                    onChange={e => handleUpdateBatchRow(idx, 'sheetsPerLearner', Math.max(1, parseInt(e.target.value, 10) || 1))}
                                    aria-label={`Sheets per learner row ${idx + 1}`}
                                    className="app-input app-input-mono min-w-0 !px-2 !py-1.5 text-right text-xs tabular-nums"
                                    required
                                  />
                                </td>
                                <td>
                                  <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={row.printedPagesPerLearner}
                                    onChange={e => handleUpdateBatchRow(idx, 'printedPagesPerLearner', Math.max(1, parseInt(e.target.value, 10) || 1))}
                                    aria-label={`Printed pages per learner row ${idx + 1}`}
                                    className="app-input app-input-mono min-w-0 !px-2 !py-1.5 text-right text-xs tabular-nums"
                                    required
                                  />
                                </td>
                                <td className="text-right font-mono text-xs tabular-nums">
                                  <div className="font-semibold text-slate-900 dark:text-slate-100" title="Cost per sheet">
                                    {currencySymbol}{rowCps.toFixed(4)}
                                  </div>
                                  <div className="text-[10px] text-slate-400">
                                    {totalRowSheets.toLocaleString()} sh
                                  </div>
                                </td>
                                <td className="text-right font-mono text-xs font-semibold tabular-nums text-amber-700 dark:text-amber-300">
                                  {formatCurrency(rowMatCost, currency)}
                                </td>
                                <td className="text-right">
                                  {batchRows.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() => setBatchRows(prev => prev.filter((_, i) => i !== idx))}
                                      aria-label={`Remove class row ${idx + 1}`}
                                      className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-500 dark:hover:bg-rose-500/10"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    )}
                    {duplicateClassNames.size > 0 && (
                      <div className="border-t border-amber-200 bg-amber-50 px-3 py-1.5 text-2xs font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                        Each class row should have a unique class name within the same batch.
                      </div>
                    )}
                    <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50/70 px-3 py-2 dark:border-white/10 dark:bg-white/[0.02]">
                      <button type="button" onClick={handleAddBatchRow} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-brand-600 transition hover:bg-brand-50 dark:text-brand-400 dark:hover:bg-brand-500/10">
                        <Plus className="h-3.5 w-3.5" /> Add class
                      </button>
                      <span className="font-mono text-2xs text-slate-500">{paperSize} · {printSide}</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Right column: Live Costing Preview */}
              <aside className="modal-paper h-fit space-y-3 p-4 min-[900px]:sticky min-[900px]:top-0">
                <div className="modal-section-title">Costing Preview</div>
                <div className="space-y-1.5 text-caption">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">School</span>
                    <span className="truncate font-semibold text-slate-900 dark:text-white">
                      {customers.find(c => String(c.id) === String(schoolCustomerId))?.companyName || '—'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Date</span>
                    <span className="font-mono text-2xs text-slate-800 dark:text-slate-100">{productionDate}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Format</span>
                    <span className="font-mono text-2xs text-slate-800 dark:text-slate-100">{paperSize} · {printSide}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Classes</span>
                    <span className="font-mono text-2xs font-semibold text-slate-800 dark:text-slate-100">{batchRows.length}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Total learners</span>
                    <span className="font-mono text-2xs font-semibold tabular-nums text-slate-800 dark:text-slate-100">
                      {batchPreview.totalLearners.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Total sheets</span>
                    <span className="font-mono text-2xs tabular-nums text-slate-800 dark:text-slate-100">
                      {batchPreview.totalSheets.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Printed pages</span>
                    <span className="font-mono text-2xs tabular-nums text-slate-800 dark:text-slate-100">
                      {batchPreview.totalImp.toLocaleString()}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5 border-t border-slate-200 pt-3 text-caption dark:border-white/10">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Auto CPS (per sheet)</span>
                    <span className="font-mono text-2xs font-semibold tabular-nums text-slate-900 dark:text-white">
                      {currencySymbol}{batchPreview.avgCps.toFixed(4)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Cost / learner</span>
                    <span className="font-mono text-2xs tabular-nums text-slate-700 dark:text-slate-200">
                      {formatCurrency(batchPreview.costPerLearner, currency)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Paper · Toner</span>
                    <span className="font-mono text-2xs tabular-nums text-slate-600 dark:text-slate-300">
                      {formatCurrency(batchPreview.pCost, currency)} · {formatCurrency(batchPreview.tCost, currency)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Material cost</span>
                    <span className="font-mono font-semibold tabular-nums text-amber-700 dark:text-amber-300">
                      {formatCurrency(batchPreview.matCost, currency)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500 dark:text-slate-400">Est. billing</span>
                    <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                      {formatCurrency(batchPreview.revenue, currency)}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between border-t border-dashed border-slate-200 pt-2 dark:border-white/10">
                    <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Est. Profit</span>
                    <span className="font-mono text-lg font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                      {formatCurrency(batchPreview.profit, currency)}
                    </span>
                  </div>
                </div>

                <div className="flex items-start gap-2 rounded-lg bg-slate-50 p-2.5 text-2xs text-slate-600 dark:bg-white/[0.04] dark:text-slate-300">
                  <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span>One row per class. Paper cost uses sheets per learner, toner cost uses printed pages per learner, and CPS (cost per sheet) is calculated automatically.</span>
                </div>
              </aside>
            </div>
          </div>

          <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
            <span className="modal-status">
              {batchRows.length} class{batchRows.length === 1 ? '' : 'es'} · {batchPreview.totalLearners.toLocaleString()} learners · Billing {formatCurrency(batchPreview.revenue, currency)}
            </span>
            <div className="flex items-center gap-2.5">
              <button type="button" onClick={() => setIsAddModalOpen(false)} className="btn btn-secondary modal-btn-secondary">Cancel</button>
              <button
                type="submit"
                form="exam-batch-form"
                disabled={duplicateClassNames.size > 0 || batchSubmitting}
                className="btn modal-btn-primary disabled:opacity-50"
              >
                {batchSubmitting
                  ? 'Queuing…'
                  : `Queue ${batchRows.length} Class Exam Job${batchRows.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </footer>
        </form>
      </ModalShell>

      {/* Consolidated School Invoice Modal */}
      {isInvoiceReviewOpen && activeConsolidatedSchool && (
        <ModalShell open onClose={() => setIsInvoiceReviewOpen(false)} size="5xl" titleId="exam-invoice-review-title">
          <ModalHeader
            titleId="exam-invoice-review-title"
            title="School Exam Invoice Review"
            subtitle={`${activeConsolidatedSchool.companyName} · ${selectedClassBillingGroups.length} class line(s) · ${selectedPapers.length} paper(s)`}
            icon={<FileText className="h-4 w-4" />}
            tone="brand"
            onClose={() => setIsInvoiceReviewOpen(false)}
          />
          <form id="exam-invoice-form" onSubmit={handleConfirmConsolidatedInvoice} className="flex min-h-0 flex-1 flex-col">
            <ModalBody>
              <div className="grid grid-cols-1 gap-4 min-[900px]:grid-cols-[300px_minmax(0,1fr)]">
                <aside className="space-y-4">
                  <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.03]">
                    <div className="text-2xs font-semibold uppercase tracking-[0.14em] text-slate-500 dark:text-slate-400">School</div>
                    <div className="mt-1.5 text-sm font-semibold text-slate-900 dark:text-white">{activeConsolidatedSchool.companyName}</div>
                    <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{selectedClassBillingGroups.length} classes · {selectedPapers.length} papers</div>
                  </div>
                  <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.03]">
                    <label className="block"><span className="app-label">Invoice memo</span>
                      <textarea value={invoiceNotes} onChange={e => setInvoiceNotes(e.target.value)} rows={3} placeholder="Optional note on the invoice" className="app-input mt-1 py-2" />
                    </label>
                    <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-white/10 dark:bg-slate-950/40">
                      <span className="text-slate-700 dark:text-slate-200">Apply sales tax ({(companyProfile.salesTaxRate * 100).toFixed(1)}%)</span>
                      <input type="checkbox" checked={invoiceIncludeTax} onChange={e => setInvoiceIncludeTax(e.target.checked)} className="h-4 w-4 accent-teal-600" />
                    </label>
                    {schoolActiveContracts.length > 0 && (
                      <div className="space-y-2">
                        <div className="app-label">Prepaid contract</div>
                        <select
                          value={selectedContractId}
                          onChange={e => {
                            setSelectedContractId(e.target.value);
                            const ctr = schoolActiveContracts.find(c => c.id === e.target.value);
                            const firstPending = ctr?.assessments.find(a => a.status === 'pending');
                            setSelectedAssessmentNumber(firstPending ? firstPending.assessmentNumber : '');
                          }}
                          className="app-input"
                        >
                          <option value="">-- Standard Invoice (Bill to A/R) --</option>
                          {schoolActiveContracts.map(c => <option key={c.id} value={c.id}>{c.contractNumber} (Bal: {formatCurrency(c.remainingBalance, currency)})</option>)}
                        </select>
                        {selectedContractId && (
                          <select value={selectedAssessmentNumber} onChange={e => setSelectedAssessmentNumber(e.target.value ? Number(e.target.value) : '')} className="app-input" required>
                            {schoolActiveContracts.find(c => c.id === selectedContractId)?.assessments.filter(a => a.status === 'pending').map(a => (
                              <option key={a.assessmentNumber} value={a.assessmentNumber}>#{a.assessmentNumber}: {a.label} ({a.scheduledDate} · {formatCurrency(a.agreedAmount, currency)})</option>
                            ))}
                          </select>
                        )}
                      </div>
                    )}
                  </div>
                </aside>

                <section className="space-y-4">
                  <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.03]">
                    <div className="flex flex-wrap gap-2">
                      {selectedClassBillingGroups.map((grp, idx) => (
                        <span key={idx} className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 dark:bg-white/[0.06] dark:text-slate-200">{grp.className}</span>
                      ))}
                    </div>
                    {isMobileLayout ? (
                      <div className="record-card-list mt-3">
                        {selectedClassBillingGroups.map((grp, idx) => (
                          <MobileRecordCard
                            key={idx}
                            title={grp.className}
                            subtitle={grp.papers.map(p => `${p.subjectName} (${p.pages}pp)`).join(', ')}
                            amount={formatCurrency(grp.classAmount, currency)}
                            amountLabel="Class Billing"
                            fields={[
                              { label: 'Learners × Rate', value: `${grp.learnersCount} × ${formatCurrency(grp.pricePerLearner, currency)}`, mono: true, fullWidth: true },
                            ]}
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="mt-4 overflow-hidden rounded-xl border border-slate-200 dark:border-white/10">
                        <table className="data-table">
                          <thead>
                            <tr><th className="text-left">Class</th><th className="text-left">Learners × Rate</th><th className="text-right">Amount</th></tr>
                          </thead>
                          <tbody>
                            {selectedClassBillingGroups.map((grp, idx) => (
                              <tr key={idx}>
                                <td><div className="font-medium text-slate-900 dark:text-white">{grp.className}</div><div className="text-xs text-slate-500 dark:text-slate-400">{grp.papers.map(p => `${p.subjectName} (${p.pages}pp)`).join(', ')}</div></td>
                                <td className="font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">{grp.learnersCount} × {formatCurrency(grp.pricePerLearner, currency)}</td>
                                <td className="text-right font-mono font-semibold text-slate-900 dark:text-white whitespace-nowrap">{formatCurrency(grp.classAmount, currency)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.03]">
                    <div className="space-y-2 text-sm">
                      <div className="flex justify-between text-slate-500 dark:text-slate-400"><span>Subtotal</span><span className="font-mono text-slate-900 dark:text-white">{formatCurrency(consolidatedSubtotal, currency)}</span></div>
                      <div className="flex justify-between text-slate-500 dark:text-slate-400"><span>Tax</span><span className="font-mono text-slate-900 dark:text-white">{formatCurrency(consolidatedTax, currency)}</span></div>
                      <div className="flex items-end justify-between border-t border-slate-200 pt-3 dark:border-white/10">
                        <span className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-500 dark:text-slate-400">Total due</span>
                        <span className="font-mono text-2xl font-semibold text-slate-900 dark:text-white">{formatCurrency(consolidatedSubtotal + consolidatedTax, currency)}</span>
                      </div>
                      <div className="text-right text-xs font-medium text-emerald-700 dark:text-emerald-300">Real profit: {formatCurrency(consolidatedProfit, currency)} ({consolidatedSubtotal > 0 ? ((consolidatedProfit / consolidatedSubtotal) * 100).toFixed(1) : '0.0'}%)</div>
                    </div>
                  </div>
                </section>
              </div>
            </ModalBody>
            <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
              <span className="modal-status">{selectedClassBillingGroups.length} class line{selectedClassBillingGroups.length === 1 ? '' : 's'} · {selectedPapers.length} paper{selectedPapers.length === 1 ? '' : 's'}</span>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => setIsInvoiceReviewOpen(false)} className="btn btn-secondary modal-btn-secondary">Cancel</button>
                <button type="submit" form="exam-invoice-form" className="btn modal-btn-primary">Save &amp; Finalise</button>
              </div>
            </footer>
          </form>
        </ModalShell>
      )}

      {/* Production Timeline & Audit Modal */}
      {timelinePaper && (
        <ModalShell open onClose={() => setTimelinePaper(null)} size="3xl" titleId="exam-timeline-title">
          <ModalHeader
            titleId="exam-timeline-title"
            title="Production Timeline"
            subtitle={`${timelinePaper.jobNumber} · append-only production events`}
            icon={<History className="h-4 w-4" />}
            tone="brand"
            onClose={() => setTimelinePaper(null)}
          />
          <ModalBody>
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 min-[600px]:grid-cols-4">
                {[
                  ['Status', timelinePaper.status],
                  ['QC', timelinePaper.qcStatus || 'pending'],
                  ['Good / Spoiled', `${timelinePaper.goodCopies ?? 0} / ${timelinePaper.spoiledCopies ?? 0}`],
                  ['Version', `v${timelinePaper.productionVersion ?? 1}`],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-white/[0.03]">
                    <div className="text-2xs font-semibold uppercase tracking-[0.14em] text-slate-500 dark:text-slate-400">{label}</div>
                    <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">{value}</div>
                  </div>
                ))}
              </div>
              {timelineLoading && <div className="text-sm text-slate-500 dark:text-slate-400">Loading authoritative events…</div>}
              {!timelineLoading && timelineEvents.length === 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-200">No production events have been recorded for this paper yet.</div>
              )}
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-white/[0.03]">
                <div className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                  {timelineEvents.map(ev => (
                    <div key={ev.id} className="flex flex-col gap-1 p-3.5 min-[600px]:flex-row min-[600px]:items-start min-[600px]:justify-between min-[600px]:gap-4">
                      <div>
                        <div className="font-medium text-slate-900 dark:text-white">{ev.eventType}{ev.fromStatus || ev.toStatus ? ` · ${ev.fromStatus || '—'} → ${ev.toStatus || '—'}` : ''}</div>
                        {ev.reason && <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{ev.reason}</div>}
                        <div className="mt-1 font-mono text-2xs text-slate-400">{ev.journalTxnId ? `Journal #${ev.journalTxnId} · ` : ''}{ev.invoiceId ? `Invoice #${ev.invoiceId} · ` : ''}{ev.quantityDelta != null ? `Qty ${ev.quantityDelta} · ` : ''}actor #{ev.actorUserId ?? '—'}</div>
                      </div>
                      <div className="whitespace-nowrap font-mono text-2xs text-slate-400">{String(ev.createdAt).slice(0, 19).replace('T', ' ')}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </ModalBody>
          <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
            <span className="modal-status">{timelineEvents.length} event{timelineEvents.length === 1 ? '' : 's'}</span>
            <button type="button" onClick={() => setTimelinePaper(null)} className="btn btn-secondary modal-btn-secondary">Close</button>
          </footer>
        </ModalShell>
      )}

      {/* Controlled Cancellation Modal */}
      {cancelTarget && (
        <ModalShell open onClose={() => setCancelTarget(null)} size="lg" titleId="exam-cancel-title">
          <ModalHeader
            titleId="exam-cancel-title"
            title={`Cancel ${cancelTarget.jobNumber}`}
            subtitle="Releases reservations and writes off non-recoverable WIP."
            icon={<Ban className="h-4 w-4" />}
            tone="rose"
            onClose={() => setCancelTarget(null)}
          />
          <form onSubmit={handleCancelExamPaper} className="flex min-h-0 flex-1 flex-col">
            <ModalBody>
              <div className="space-y-4">
                <p className="text-sm text-slate-600 dark:text-slate-300">Material reservations are released and unused issued material is returned. The record is retained with an append-only cancellation event. Delivered, dispatched and invoiced papers cannot be cancelled.</p>
                <label className="block">
                  <span className="app-label">Cancellation reason <span className="text-rose-600">*</span></span>
                  <textarea id="cancel-reason" value={cancelReason} onChange={e => setCancelReason(e.target.value)} rows={3} required className="app-input mt-1 py-2" placeholder="Why is this examination paper being cancelled?" />
                </label>
              </div>
            </ModalBody>
            <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
              <span className="modal-status">This cannot be undone from here</span>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => setCancelTarget(null)} className="btn btn-secondary modal-btn-secondary">Keep Paper</button>
                <button type="submit" disabled={examActionBusy || !cancelReason.trim()} className="btn modal-btn-danger disabled:opacity-50">{examActionBusy ? 'Cancelling…' : 'Cancel Paper'}</button>
              </div>
            </footer>
          </form>
        </ModalShell>
      )}

      {/* Controlled Reprint Modal */}
      {reprintTarget && (
        <ModalShell open onClose={() => setReprintTarget(null)} size="lg" titleId="exam-reprint-title">
          <ModalHeader
            titleId="exam-reprint-title"
            title="Raise Reprint"
            subtitle={`${reprintTarget.jobNumber} · new production record linked to original`}
            icon={<RotateCcw className="h-4 w-4" />}
            tone="brand"
            onClose={() => setReprintTarget(null)}
          />
          <form onSubmit={handleReprintExamPaper} className="flex min-h-0 flex-1 flex-col">
            <ModalBody>
              <div className="space-y-4">
                <p className="text-sm text-slate-600 dark:text-slate-300">The original paper, its costs and its invoice are never modified.</p>
                <label className="block">
                  <span className="app-label">Reprint reason <span className="text-rose-600">*</span></span>
                  <textarea id="reprint-reason" value={reprintReason} onChange={e => setReprintReason(e.target.value)} rows={3} required className="app-input mt-1 py-2" placeholder="For example QC failure, damaged in transit or exam office shortage" />
                </label>
                <label className="block">
                  <span className="app-label">Reprint copies</span>
                  <input id="reprint-copies" type="number" min="1" value={reprintCopies} onChange={e => setReprintCopies(parseInt(e.target.value) || 0)} className="app-input app-input-mono mt-1 w-full min-[600px]:w-40 text-right tabular-nums" />
                </label>
              </div>
            </ModalBody>
            <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
              <span className="modal-status">Original job stays untouched</span>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => setReprintTarget(null)} className="btn btn-secondary modal-btn-secondary">Close</button>
                <button type="submit" disabled={examActionBusy || !reprintReason.trim()} className="btn modal-btn-primary disabled:opacity-50">{examActionBusy ? 'Creating reprint…' : 'Create Reprint Job'}</button>
              </div>
            </footer>
          </form>
        </ModalShell>
      )}

      {/* Examination Reconciliation Modal */}
      {reconciliationOpen && (
        <ModalShell open onClose={() => setReconciliationOpen(false)} size="3xl" titleId="exam-reconciliation-title">
          <ModalHeader
            titleId="exam-reconciliation-title"
            title="Examination Reconciliation"
            subtitle="Production, invoicing and stock consistency checks."
            icon={<ShieldCheck className="h-4 w-4" />}
            tone="brand"
            onClose={() => setReconciliationOpen(false)}
          />
          <ModalBody>
            <div className="space-y-2">
              {!reconciliation && <div className="text-sm text-slate-500 dark:text-slate-400">Reading authoritative records…</div>}
              {reconciliation?.checks?.map((check: any) => (
                <div key={check.key} className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-3.5 min-[600px]:flex-row min-[600px]:items-center min-[600px]:justify-between min-[600px]:gap-3 dark:border-white/10 dark:bg-white/[0.03]">
                  <div>
                    <div className="font-medium text-slate-900 dark:text-white">{check.label}</div>
                    {check.detail && <div className="mt-1 font-mono text-2xs text-slate-400">{Object.entries(check.detail).map(([k, v]) => `${k}: ${v}`).join(' · ')}</div>}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-semibold text-slate-900 dark:text-white">{typeof check.value === 'object' && check.value !== null ? (check.value.count ?? JSON.stringify(check.value)) : check.value}</span>
                    <span className={`rounded-md px-2 py-0.5 text-2xs font-semibold uppercase ${check.status === 'critical' ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300' : check.status === 'attention' ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'}`}>{check.status}</span>
                  </div>
                </div>
              ))}
              {reconciliation && <div className="pt-2 font-mono text-2xs text-slate-400">Generated {String(reconciliation.generatedAt).slice(0, 19).replace('T', ' ')} · {reconciliation.criticalCount} critical · {reconciliation.attentionCount} attention</div>}
            </div>
          </ModalBody>
          <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
            <span className="modal-status">{reconciliation ? `${reconciliation.checks?.length ?? 0} checks run` : 'Reading records…'}</span>
            <button type="button" onClick={() => setReconciliationOpen(false)} className="btn btn-secondary modal-btn-secondary">Close</button>
          </footer>
        </ModalShell>
      )}
      {/* Complete Class Production Modal (Exact Printed Pages, Sheets & Wastage) */}
      {completeTargetClass && completePreview && (
        <ModalShell
          open
          onClose={() => {
            if (!completeSubmitting) setCompleteTargetClassKey(null);
          }}
          size="3xl"
          titleId="exam-complete-class-title"
        >
          <ModalHeader
            titleId="exam-complete-class-title"
            title={`Complete Production — ${completeTargetClass.className}`}
            subtitle={`${completeTargetClass.schoolName} · ${completeTargetClass.assessmentName} · ${completePreview.learners} learners + ${completePreview.teacherCopies} teacher (${completePreview.productionCopies} total copies)`}
            icon={<CheckCircle2 className="h-4 w-4" />}
            tone="emerald"
            onClose={() => {
              if (!completeSubmitting) setCompleteTargetClassKey(null);
            }}
          />
          <form id="exam-complete-class-form" onSubmit={handleConfirmCompleteClassProduction} className="flex min-h-0 flex-1 flex-col">
            <ModalBody>
              <div className="space-y-4">
                {completeError && (
                  <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{completeError}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
                  <div>
                    <label htmlFor="complete-pages-per-learner" className="app-label">
                      Exact Printed Pages per Learner *
                    </label>
                    <input
                      id="complete-pages-per-learner"
                      type="number"
                      min={1}
                      step={1}
                      value={completePagesPerLearner}
                      onChange={e => setCompletePagesPerLearner(e.target.value)}
                      className="app-input app-input-mono mt-1 text-right tabular-nums"
                      required
                    />
                    <p className="mt-1 text-2xs text-slate-500 dark:text-slate-400">
                      Used to calculate exact toner impressions ({completePreview.productionCopies} copies).
                    </p>
                  </div>
                  <div>
                    <label htmlFor="complete-sheets-per-learner" className="app-label">
                      Exact Sheets per Learner *
                    </label>
                    <input
                      id="complete-sheets-per-learner"
                      type="number"
                      min={1}
                      step={1}
                      value={completeSheetsPerLearner}
                      onChange={e => setCompleteSheetsPerLearner(e.target.value)}
                      className="app-input app-input-mono mt-1 text-right tabular-nums"
                      required
                    />
                    <p className="mt-1 text-2xs text-slate-500 dark:text-slate-400">
                      Used to calculate exact physical sheets deducted from paper inventory.
                    </p>
                  </div>
                  <div>
                    <label htmlFor="complete-waste-sheets" className="app-label">
                      Wasted Papers (Sheets) *
                    </label>
                    <input
                      id="complete-waste-sheets"
                      type="number"
                      min={0}
                      step={1}
                      value={completeWasteSheets}
                      onChange={e => setCompleteWasteSheets(e.target.value)}
                      className="app-input app-input-mono mt-1 text-right tabular-nums"
                      required
                    />
                    <p className="mt-1 text-2xs text-slate-500 dark:text-slate-400">
                      Spoiled or jammed sheets added to total paper inventory deduction.
                    </p>
                  </div>
                  <div>
                    <label htmlFor="complete-waste-pages" className="app-label">
                      Wasted Printed Pages (Toner) *
                    </label>
                    <input
                      id="complete-waste-pages"
                      type="number"
                      min={0}
                      step={1}
                      value={completeWastePages}
                      onChange={e => setCompleteWastePages(e.target.value)}
                      className="app-input app-input-mono mt-1 text-right tabular-nums"
                      required
                    />
                    <p className="mt-1 text-2xs text-slate-500 dark:text-slate-400">
                      Spoiled printed impressions added to total toner inventory deduction.
                    </p>
                  </div>
                </div>

                <label className="block">
                  <span className="app-label">Production &amp; Wastage Notes (optional)</span>
                  <input
                    id="complete-notes"
                    type="text"
                    value={completeNotes}
                    onChange={e => setCompleteNotes(e.target.value)}
                    placeholder="e.g. Press counter verified, staple finisher clear"
                    className="app-input mt-1"
                  />
                </label>

                <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-white/10 dark:bg-white/[0.03]">
                    <div className="text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Paper Inventory Deduction
                    </div>
                    <div className="mt-1 font-mono text-lg font-bold text-slate-900 dark:text-white">
                      {completePreview.totalSheets.toLocaleString()} sheets
                    </div>
                    <div className="mt-1 space-y-0.5 font-mono text-2xs text-slate-500 dark:text-slate-400">
                      <div>Item: {completePreview.paperItemName}</div>
                      <div>Good: {completePreview.goodSheets.toLocaleString()} sh ({completePreview.sheetsPerLearner} × {completePreview.productionCopies})</div>
                      <div>Wastage: +{completePreview.wasteSheets.toLocaleString()} sh</div>
                      {canReadCosts && (
                        <div className="font-semibold text-amber-700 dark:text-amber-300">
                          Cost: {formatCurrency(completePreview.totalPaperCost, currency)}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-white/10 dark:bg-white/[0.03]">
                    <div className="text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Toner Inventory Deduction
                    </div>
                    <div className="mt-1 font-mono text-lg font-bold text-slate-900 dark:text-white">
                      {completePreview.totalPrintedPages.toLocaleString()} pages
                    </div>
                    <div className="mt-1 space-y-0.5 font-mono text-2xs text-slate-500 dark:text-slate-400">
                      <div>Item: {completePreview.tonerItemName}</div>
                      <div>Good: {completePreview.goodPrintedPages.toLocaleString()} pp ({completePreview.pagesPerLearner} × {completePreview.productionCopies})</div>
                      <div>Wastage: +{completePreview.wastePages.toLocaleString()} pp</div>
                      {canReadCosts && (
                        <div className="font-semibold text-amber-700 dark:text-amber-300">
                          Cost: {formatCurrency(completePreview.totalTonerCost, currency)}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 dark:border-amber-500/20 dark:bg-amber-500/10">
                    <div className="text-2xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                      Wastage Summary
                    </div>
                    <div className="mt-1 font-mono text-lg font-bold text-amber-800 dark:text-amber-200">
                      {completePreview.wasteSheets.toLocaleString()} sh · {completePreview.wastePages.toLocaleString()} pp
                    </div>
                    <div className="mt-1 space-y-0.5 font-mono text-2xs text-amber-700/90 dark:text-amber-300/90">
                      <div>
                        Sheet waste rate:{' '}
                        {completePreview.totalSheets > 0
                          ? ((completePreview.wasteSheets / completePreview.totalSheets) * 100).toFixed(2)
                          : '0.00'}
                        %
                      </div>
                      <div>
                        Page waste rate:{' '}
                        {completePreview.totalPrintedPages > 0
                          ? ((completePreview.wastePages / completePreview.totalPrintedPages) * 100).toFixed(2)
                          : '0.00'}
                        %
                      </div>
                      {canReadCosts && (
                        <div className="font-semibold">
                          Waste Cost: {formatCurrency(completePreview.totalWasteCost, currency)}
                        </div>
                      )}
                      {canReadCosts && (
                        <div className="font-semibold text-slate-900 dark:text-white">
                          Total Material: {formatCurrency(completePreview.totalMaterialCost, currency)}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </ModalBody>
            <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
              <span className="modal-status">
                Deducts {completePreview.totalSheets.toLocaleString()} sheets &amp; {completePreview.totalPrintedPages.toLocaleString()} impressions from inventory
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={completeSubmitting}
                  onClick={() => setCompleteTargetClassKey(null)}
                  className="btn btn-secondary modal-btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  form="exam-complete-class-form"
                  disabled={completeSubmitting}
                  className="btn modal-btn-primary disabled:opacity-50"
                >
                  {completeSubmitting ? 'Recording & Deducting…' : 'Confirm & Deduct Inventory'}
                </button>
              </div>
            </footer>
          </form>
        </ModalShell>
      )}

      <TransactionDetailDrawer
        open={Boolean(detailPaper)}
        onClose={() => setDetailPaper(null)}
        backLabel="Examinations"
        title={detailPaper ? `Exam Paper ${detailPaper.jobNumber}` : 'Examination Paper'}
        number={detailPaper?.jobNumber}
        typeLabel="Examination Batch"
        subtitle={
          detailPaper
            ? `${customers.find(c => c.id === detailPaper.schoolCustomerId)?.companyName || 'School'} · ${detailPaper.assessmentName} · ${detailPaper.className}`
            : undefined
        }
        statusBadge={detailPaper ? paperStatusPill(detailPaper) : null}
        actions={detailPaper ? renderPaperActions(detailPaper) : null}
        onPrint={
          detailPaper
            ? () => {
                if ((detailPaper as any).linkedInvoiceId) {
                  void openLinkedInvoicePreview(detailPaper);
                } else {
                  const batchId = Number(detailPaper.id);
                  if (Number.isInteger(batchId) && batchId > 0) {
                    void openDocumentPreviewFor('exam_batch', batchId, 'Unable to load examination preview');
                  } else {
                    // No persisted batch record to preview — print the drawer
                    // view as-is (verified-QR workspace print fallback).
                    void printWorkspaceWithVerifiedQr({
                      documentKind: 'exam_batch',
                      documentNumber: detailPaper.jobNumber || 'EXAM-BATCH',
                      title: `${detailPaper.assessmentName} · ${detailPaper.className}`,
                    }).catch(err =>
                      triggerShortcutNotice(err?.message || 'Unable to print verified exam batch.', 'error')
                    );
                  }
                }
              }
            : undefined
        }
        sendPayload={
          detailPaper
            ? (() => {
                const school = customers.find(c => c.id === detailPaper.schoolCustomerId);
                const estBilling = Number(detailPaper.learnersCount || 0) * Number(detailPaper.pricePerLearner || 0);
                return {
                  documentType: 'Examination Batch',
                  documentNumber: detailPaper.jobNumber,
                  title: `${detailPaper.assessmentName} — ${detailPaper.className} ${detailPaper.subjectName}`,
                  documentKind: 'exam_batch',
                  documentId: Number.isFinite(Number(detailPaper.id)) && Number(detailPaper.id) > 0 ? Number(detailPaper.id) : undefined,
                  customerId: detailPaper.schoolCustomerId,
                  sourceModule: 'exam_paper_drawer',
                  recipientName: school?.companyName || undefined,
                  recipientEmail: school?.email || '',
                  recipientPhone: school?.phone || '',
                  amountLabel: formatCurrency(estBilling || detailPaper.materialCost, currency),
                  statusLabel: detailPaper.status,
                  summaryText: `Subject: ${detailPaper.subjectName}\nClass: ${detailPaper.className} (${detailPaper.learnersCount} learners)\nSpecs: ${detailPaper.pages} pp × ${detailPaper.copies} copies · ${detailPaper.paperSize} · ${detailPaper.printSide} · ${detailPaper.bindingType}\nSheets used: ${detailPaper.sheetsUsed.toLocaleString()} (${detailPaper.impressionsUsed.toLocaleString()} impressions)`,
                };
              })()
            : null
        }
        sections={
          detailPaper
            ? [
                {
                  key: 'specs',
                  title: 'Production specifications',
                  fields: [
                    { label: 'Assessment', value: detailPaper.assessmentName, span: 2 },
                    { label: 'Subject', value: detailPaper.subjectName, span: 2 },
                    { label: 'Class', value: detailPaper.className },
                    { label: 'Learners', value: String(detailPaper.learnersCount), mono: true },
                    { label: 'Pages × Copies', value: `${detailPaper.pages} pp × ${detailPaper.copies}`, mono: true },
                    { label: 'Format', value: `${detailPaper.paperSize} · ${detailPaper.printSide}` },
                    { label: 'Binding', value: detailPaper.bindingType || '—' },
                    { label: 'Sheets Used', value: detailPaper.sheetsUsed.toLocaleString(), mono: true },
                    { label: 'Impressions', value: detailPaper.impressionsUsed.toLocaleString(), mono: true },
                  ],
                },
                {
                  key: 'party',
                  title: 'School / Institution',
                  fields: (() => {
                    const school = customers.find(c => c.id === detailPaper.schoolCustomerId);
                    return [
                      { label: 'School', value: school?.companyName || 'Unknown School', span: 2 },
                      { label: 'Email', value: school?.email || '—', span: 2 },
                      { label: 'Phone', value: school?.phone || '—', span: 2 },
                    ];
                  })(),
                },
                {
                  key: 'amounts',
                  title: 'Costing & billing',
                  fields: [
                    { label: 'Rate / Learner', value: formatCurrency(detailPaper.pricePerLearner, currency), mono: true },
                    { label: 'Class Billing', value: formatCurrency(Number(detailPaper.learnersCount || 0) * Number(detailPaper.pricePerLearner || 0), currency), mono: true, tone: 'teal' },
                    { label: 'Paper Cost', value: formatCurrency(detailPaper.paperCost, currency), mono: true },
                    { label: 'Toner Cost', value: formatCurrency(detailPaper.tonerCost, currency), mono: true },
                    { label: 'Total Material Cost', value: formatCurrency(detailPaper.materialCost, currency), mono: true, tone: 'amber', span: 2 },
                  ],
                },
              ]
            : []
        }
      />

      <ExcelImportModal
        open={importExcelOpen}
        onClose={() => setImportExcelOpen(false)}
        entity="exams"
        onImported={() => triggerShortcutNotice('Examination schedules imported from Excel.', 'success')}
      />
    </PageShell>
  );
};
