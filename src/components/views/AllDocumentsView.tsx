import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { ACCOUNTING_UPDATED_EVENT } from '../../services/accountingApi';
import { documentsApi } from '../../services/documentsApi';
import { commercialApi } from '../../services/commercialApi';
import { openSalesOrderRecord } from '../../services/recordNavigation';
import { TransactionDetailDrawer } from '../../transaction-interaction';
import {
  DocumentPreviewKind,
  UnifiedDocumentCategory,
  UnifiedDocumentRecord,
  mapApiPreviewToModel,
  mapContractToPreviewModel,
  mapExamBatchToPreviewModel,
  mapLocalInvoiceToPreviewModel,
  mapQuickPrintToPreviewModel,
} from '../../types/documents';
import { formatCurrency } from '../../utils/currency';
import { AdvancedActionsMenu } from '../actions/AdvancedActionsMenu';
import { resolveActions } from '../../actions/evaluateActions';
import type { ActionEligibilityContext, AdvancedActionDefinition } from '../../actions/types';
import {
  FolderOpen,
  Search,
  Upload,
  Eye,
  Printer,
  Download,
  FileSpreadsheet,
  Trash2,
  FileText,
  Receipt,
  BookOpen,
  Paperclip,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  X,
  ShieldCheck,
  ShoppingCart,
} from 'lucide-react';
import {
  Button,
  CompactStatusPill,
  CompactTransactionCard,
  CompactTxnMeta,
  EmptyState,
  InlineAlert,
  LoadingState,
  MetricTile,
  PageHeader,
  PageShell,
  StatusBadge,
  Tabs,
  formatCompactTxnDate,
  type CompactAmountTone,
  type CompactStatusTone,
  type Tone,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { appDialog } from '../../design-system';
import { SecureUploadModal } from '../modals/SecureUploadModal';
import { RecordNumberLink } from '../common/RecordNumberLink';
import { navigateByRecordReference } from '../../services/recordNavigation';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';

const KIND_LABELS: Record<DocumentPreviewKind, string> = {
  invoice: 'Invoice',
  sales_receipt: 'Sales Receipt',
  estimate: 'Quote / Estimate',
  quote: 'Quote',
  credit_memo: 'Credit Memo',
  payment_receipt: 'Payment Receipt',
  bill: 'Vendor Bill',
  purchase_order: 'Purchase Order',
  contract: 'Printing Contract',
  exam_batch: 'Exam Production Sheet',
  printing_job: 'Quick Print Job',
  sales_order: 'Sales Order',
  delivery_note: 'Delivery Note / POD',
  work_order: 'Work Order',
  supplier_payment: 'Supplier Payment',
  goods_receipt: 'Goods Receipt',
  purchase_requisition: 'Purchase Requisition',
  vendor_credit: 'Vendor Credit',
  expense_claim: 'Expense Claim',
  journal_entry: 'Journal Entry',
  attachment: 'Uploaded File',
};

function getStatusTone(status: string): Tone {
  const s = (status || '').toLowerCase();
  if (s === 'paid' || s === 'completed' || s === 'active' || s === 'posted' || s === 'stored') {
    return 'success';
  }
  if (s === 'invoiced' || s === 'sent') {
    return 'info';
  }
  if (s === 'partial' || s === 'pending' || s === 'pending_invoice' || s === 'printing' || s === 'queued') {
    return 'warning';
  }
  if (s === 'voided' || s === 'cancelled' || s === 'overdue' || s === 'rejected') {
    return 'danger';
  }
  return 'neutral';
}

function getCompactStatusTone(status: string): CompactStatusTone {
  switch (getStatusTone(status)) {
    case 'success':
      return 'paid';
    case 'info':
      return 'info';
    case 'warning':
      return 'open';
    case 'danger':
      return 'danger';
    default:
      return 'neutral';
  }
}

function getCompactAmountTone(status: string): CompactAmountTone {
  const s = (status || '').toLowerCase();
  if (
    s === 'paid' ||
    s === 'completed' ||
    s === 'active' ||
    s === 'posted' ||
    s === 'stored' ||
    s === 'approved' ||
    s === 'received' ||
    s === 'invoiced'
  ) {
    return 'paid';
  }
  if (s === 'voided' || s === 'cancelled') {
    return 'paid';
  }
  if (s === 'overdue' || s === 'rejected') {
    return 'danger';
  }
  if (
    s === 'partial' ||
    s === 'pending' ||
    s === 'pending_invoice' ||
    s === 'open' ||
    s === 'draft' ||
    s === 'sent' ||
    s === 'printing' ||
    s === 'queued'
  ) {
    return 'open';
  }
  return 'neutral';
}

function isCompactMutedStatus(status: string): boolean {
  const s = (status || '').toLowerCase();
  return s === 'voided' || s === 'cancelled';
}

function formatStatusLabel(status: string): string {
  return String(status || 'open')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, ch => ch.toUpperCase());
}

export const AllDocumentsView: React.FC = () => {
  const {
    companyProfile,
    customers,
    invoices: localInvoices,
    printingContracts,
    examPapers,
    quickPrintJobs,
    tableDensity,
    openDocumentPreview,
    generateAndSyncWorkflowInvoice,
    linkContractDepositInvoice,
    linkExamPapersInvoice,
    linkQuickPrintInvoice,
    getInvoiceById,
    setCurrentView,
    triggerShortcutNotice,
  } = useAccounting();
  const { activeCompany, hasPermission, authenticated, permissions } = useAuth();

  const { width: viewportWidth } = useResponsiveHeader();
  const isCompactCardLayout = viewportWidth < 1200;

  const currency = companyProfile.currency || 'K';
  const canReadBills = hasPermission('bills:read');
  const canReadCosts = hasPermission('estimates:read_costs');
  const canWriteInvoices = hasPermission('invoices:write');
  const canWriteQuotes = hasPermission('estimates:write');
  const canWriteAttachments = hasPermission('attachments:write');

  const initialDocsCache = useMemo(
    () => getViewCache<UnifiedDocumentRecord[]>('documents:list', activeCompany?.id),
    [activeCompany?.id]
  );

  const [pgDocuments, setPgDocuments] = useState<UnifiedDocumentRecord[]>(() => initialDocsCache ?? []);
  const [loading, setLoading] = useState(() => !initialDocsCache);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<'all' | UnifiedDocumentCategory>('all');
  const [kindFilter, setKindFilter] = useState<'all' | DocumentPreviewKind>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Upload Attachment Modal
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [detailDoc, setDetailDoc] = useState<any | null>(null);
  const [uploadEntityType, setUploadEntityType] = useState('company_vault');
  const [uploadEntityId, setUploadEntityId] = useState('1');
  const [uploadNotes, setUploadNotes] = useState('');
  const [uploadFileName, setUploadFileName] = useState('');
  const [uploadContentType, setUploadContentType] = useState('application/octet-stream');
  const [uploadBase64, setUploadBase64] = useState('');
  const [uploading, setUploading] = useState(false);

  // Secure multi-format upload modal (PDF / PNG / JPEG, server-validated)
  const [isSecureUploadOpen, setIsSecureUploadOpen] = useState(false);

  const loadDocuments = useCallback(async () => {
    const cached = getViewCache<UnifiedDocumentRecord[]>('documents:list', activeCompany?.id);
    if (!cached) {
      setLoading(true);
    }
    setErrorMsg(null);
    try {
      const resp = await documentsApi.listDocuments();
      const docs = resp.documents || [];
      setPgDocuments(docs);
      setViewCache('documents:list', docs, activeCompany?.id);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load company documents');
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id]);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  useEffect(() => {
    const handler = () => loadDocuments();
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, handler);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, handler);
  }, [loadDocuments]);

  // Merge Postgres records cleanly with active AccountingContext workflows, deduplicated by doc number/uid
  const mergedDocuments = useMemo(() => {
    const seenDocNumbers = new Set<string>(
      pgDocuments.map(d => d.documentNumber.trim().toLowerCase())
    );
    const seenUids = new Set<string>(pgDocuments.map(d => d.uid));
    const list: UnifiedDocumentRecord[] = [...pgDocuments];

    // 1. Active Contracts in AccountingContext
    for (const ctr of printingContracts) {
      const docKey = ctr.contractNumber.trim().toLowerCase();
      if (seenDocNumbers.has(docKey)) continue;
      seenDocNumbers.add(docKey);
      const school = customers.find(c => c.id === ctr.schoolCustomerId);
      list.push({
        uid: `ws-contract-${ctr.id}`,
        id: ctr.id,
        kind: 'contract',
        category: 'contracts_exams',
        documentNumber: ctr.contractNumber,
        title: ctr.title,
        counterpartyName: school?.companyName || 'School Institution',
        counterpartyId: ctr.schoolCustomerId,
        documentDate: ctr.startDate,
        dueDate: ctr.endDate,
        status: ctr.status,
        amount: ctr.totalPrepaidAmount,
        balanceDue: ctr.remainingBalance,
        currencyCode: currency,
        journalTxnId: null,
        linkedInvoiceId: ctr.depositBackendInvoiceId ?? ctr.depositInvoiceId ?? null,
        linkedInvoiceNumber: ctr.depositInvoiceNumber ?? null,
        canGenerateInvoice: !ctr.depositInvoiceId && !ctr.depositBackendInvoiceId,
        notes: ctr.notes || '',
        source: 'workspace',
        workspaceRef: { contractId: ctr.id },
      });
    }

    // 2. Active Examination Class Batches in AccountingContext
    const examGroups = new Map<string, typeof examPapers>();
    for (const paper of examPapers) {
      const key = `${paper.schoolCustomerId}__${paper.assessmentName}__${paper.className}`;
      const arr = examGroups.get(key) || [];
      arr.push(paper);
      examGroups.set(key, arr);
    }
    for (const [, group] of examGroups) {
      const lead = group[0];
      const uid = `ws-exam-${lead.id}`;
      if (seenUids.has(uid)) continue;
      const school = customers.find(c => c.id === lead.schoolCustomerId);
      const allInvoiced = group.every(p => p.status === 'invoiced');
      const linked = group.find(p => p.backendInvoiceId || p.invoiceId || p.linkedInvoiceNumber);
      const classRevenue = Math.round(lead.learnersCount * lead.pricePerLearner * 100) / 100;
      const docNum = lead.jobNumber;
      if (seenDocNumbers.has(docNum.trim().toLowerCase())) continue;

      list.push({
        uid,
        id: lead.id,
        kind: 'exam_batch',
        category: 'contracts_exams',
        documentNumber: docNum,
        title: `${lead.assessmentName} — ${lead.className} (${group.length} subject papers)`,
        counterpartyName: school?.companyName || 'School Institution',
        counterpartyId: lead.schoolCustomerId,
        documentDate: lead.productionDate,
        dueDate: null,
        status: allInvoiced ? 'invoiced' : lead.status,
        amount: classRevenue,
        balanceDue: null,
        currencyCode: currency,
        journalTxnId: null,
        linkedInvoiceId: linked?.backendInvoiceId ?? linked?.invoiceId ?? null,
        linkedInvoiceNumber: linked?.linkedInvoiceNumber ?? null,
        canGenerateInvoice: group.some(p => p.status !== 'invoiced'),
        notes: lead.notes || '',
        source: 'workspace',
        workspaceRef: { examPaperIds: group.map(p => p.id) },
      });
    }

    // 3. Active Quick Print Jobs in AccountingContext
    for (const job of quickPrintJobs) {
      const docKey = job.jobNumber.trim().toLowerCase();
      if (seenDocNumbers.has(docKey)) continue;
      seenDocNumbers.add(docKey);
      list.push({
        uid: `ws-qpr-${job.id}`,
        id: job.id,
        kind: 'printing_job',
        category: 'contracts_exams',
        documentNumber: job.jobNumber,
        title: job.title,
        counterpartyName: job.customerName,
        counterpartyId: job.customerId || null,
        documentDate: job.date,
        dueDate: null,
        status: job.invoiceId || job.backendInvoiceId ? 'invoiced' : 'completed',
        amount: job.sellingPriceTotal,
        balanceDue: null,
        currencyCode: currency,
        journalTxnId: null,
        linkedInvoiceId: job.backendInvoiceId ?? job.invoiceId ?? null,
        linkedInvoiceNumber: job.linkedInvoiceNumber ?? null,
        canGenerateInvoice: !job.invoiceId && !job.backendInvoiceId,
        notes: job.notes || '',
        source: 'workspace',
        workspaceRef: { quickPrintJobId: job.id },
      });
    }

    // 4. Local-only Invoices not already returned from Postgres
    for (const inv of localInvoices) {
      const docKey = inv.invoiceNumber.trim().toLowerCase();
      if (seenDocNumbers.has(docKey)) continue;
      seenDocNumbers.add(docKey);
      const cust = customers.find(c => c.id === inv.customerId);
      list.push({
        uid: `ws-inv-${inv.id}`,
        id: inv.id,
        kind: 'invoice',
        category: 'sales',
        documentNumber: inv.invoiceNumber,
        title: `Invoice ${inv.invoiceNumber}`,
        counterpartyName: cust?.companyName || 'Customer',
        counterpartyId: inv.customerId,
        documentDate: inv.date,
        dueDate: inv.dueDate,
        status: inv.status,
        amount: inv.total,
        balanceDue: inv.balanceDue,
        currencyCode: currency,
        journalTxnId: null,
        linkedInvoiceId: inv.backendInvoiceId ?? inv.id,
        linkedInvoiceNumber: inv.invoiceNumber,
        canGenerateInvoice: false,
        notes: inv.notes || '',
        source: 'workspace',
      });
    }

    list.sort((a, b) => (b.documentDate || '').localeCompare(a.documentDate || ''));
    return list;
  }, [pgDocuments, printingContracts, examPapers, quickPrintJobs, localInvoices, customers, currency]);

  const counts = useMemo(() => {
    return {
      all: mergedDocuments.length,
      sales: mergedDocuments.filter(d => d.category === 'sales').length,
      quotes: mergedDocuments.filter(d => d.category === 'quotes').length,
      contracts_exams: mergedDocuments.filter(d => d.category === 'contracts_exams').length,
      purchasing: mergedDocuments.filter(d => d.category === 'purchasing').length,
      files: mergedDocuments.filter(d => d.category === 'files').length,
    };
  }, [mergedDocuments]);

  const filteredDocuments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return mergedDocuments.filter(d => {
      if (categoryFilter !== 'all' && d.category !== categoryFilter) return false;
      if (kindFilter !== 'all' && d.kind !== kindFilter) return false;
      if (q) {
        return (
          d.documentNumber.toLowerCase().includes(q) ||
          d.title.toLowerCase().includes(q) ||
          d.counterpartyName.toLowerCase().includes(q) ||
          d.status.toLowerCase().includes(q) ||
          d.notes.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [mergedDocuments, categoryFilter, kindFilter, searchQuery]);

  // KPIs
  const salesTotalValue = mergedDocuments
    .filter(d => d.kind === 'invoice' || d.kind === 'sales_receipt')
    .reduce((s, d) => s + (d.amount || 0), 0);
  const contractsAndExamsCount = counts.contracts_exams;
  const vaultFilesCount = counts.files;

  const handlePreviewDocument = async (doc: UnifiedDocumentRecord) => {
    setBusyId(doc.uid);
    setErrorMsg(null);
    try {
      if (doc.source === 'postgres' && typeof doc.id === 'number') {
        const preview = await documentsApi.getDocumentPreview(doc.kind, doc.id);
        openDocumentPreview(mapApiPreviewToModel(preview, currency));
        return;
      }

      // Workspace fallback mappers
      if (doc.kind === 'contract' && doc.workspaceRef?.contractId) {
        const ctr = printingContracts.find(c => c.id === doc.workspaceRef!.contractId);
        if (ctr) {
          const cust = customers.find(c => c.id === ctr.schoolCustomerId);
          openDocumentPreview(
            mapContractToPreviewModel({
              contract: ctr,
              customer: cust,
              companyProfile,
              companyNameOverride: activeCompany?.name,
              includeCosts: canReadCosts,
              onInvoiceGenerated: ({ apiInvoice, localInvoice }) => {
                linkContractDepositInvoice(ctr.id, {
                  invoiceId: localInvoice?.id,
                  backendInvoiceId: apiInvoice.id,
                  invoiceNumber: apiInvoice.invoiceNumber,
                });
              },
            })
          );
          return;
        }
      }

      if (doc.kind === 'exam_batch' && doc.workspaceRef?.examPaperIds) {
        const papers = examPapers.filter(p => doc.workspaceRef!.examPaperIds!.includes(p.id));
        if (papers.length > 0) {
          const cust = customers.find(c => c.id === papers[0].schoolCustomerId);
          openDocumentPreview(
            mapExamBatchToPreviewModel({
              papers,
              customer: cust,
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
          return;
        }
      }

      if (doc.kind === 'printing_job' && doc.workspaceRef?.quickPrintJobId) {
        const job = quickPrintJobs.find(j => j.id === doc.workspaceRef!.quickPrintJobId);
        if (job) {
          const cust = job.customerId
            ? customers.find(c => c.id === job.customerId)
            : undefined;
          openDocumentPreview(
            mapQuickPrintToPreviewModel({
              job,
              customer: cust,
              companyProfile,
              companyNameOverride: activeCompany?.name,
              includeCosts: canReadCosts,
              onInvoiceGenerated: ({ apiInvoice, localInvoice }) => {
                linkQuickPrintInvoice(job.id, {
                  invoiceId: localInvoice?.id,
                  backendInvoiceId: apiInvoice.id,
                  invoiceNumber: apiInvoice.invoiceNumber,
                });
              },
            })
          );
          return;
        }
      }

      if (doc.kind === 'invoice') {
        const local = getInvoiceById(String(doc.id));
        if (local) {
          const cust = customers.find(c => c.id === local.customerId);
          openDocumentPreview(
            mapLocalInvoiceToPreviewModel({
              invoice: local,
              customer: cust,
              companyProfile,
              companyNameOverride: activeCompany?.name,
            })
          );
        }
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load document preview');
    } finally {
      setBusyId(null);
    }
  };

  const handleGenerateInvoiceFromRow = async (doc: UnifiedDocumentRecord) => {
    setBusyId(doc.uid);
    setErrorMsg(null);
    try {
      // If Quote / Estimate in Postgres -> accept sent quotes first, then convert
      if (doc.source === 'postgres' && (doc.kind === 'estimate' || doc.kind === 'quote') && typeof doc.id === 'number') {
        const { quoteApi } = await import('../../services/quoteApi');
        if (doc.status === 'sent') {
          await quoteApi.setStatus(Number(doc.id), 'accepted');
        }
        const res = await quoteApi.convert(Number(doc.id));
        triggerShortcutNotice(`Converted ${doc.documentNumber} → Invoice ${res.invoice?.invoiceNumber}`);
        if (res.invoice?.id) {
          const preview = await documentsApi.getDocumentPreview('invoice', res.invoice.id);
          openDocumentPreview(mapApiPreviewToModel(preview, currency));
        }
        await loadDocuments();
        return;
      }

      // Workspace Contract
      if (doc.kind === 'contract' && doc.workspaceRef?.contractId) {
        const ctr = printingContracts.find(c => c.id === doc.workspaceRef!.contractId);
        if (!ctr) return;
        const cust = customers.find(c => c.id === ctr.schoolCustomerId);
        const model = mapContractToPreviewModel({
          contract: ctr,
          customer: cust,
          companyProfile,
          companyNameOverride: activeCompany?.name,
          includeCosts: canReadCosts,
        });
        if (!model.generateInvoiceInput) return;
        const { apiInvoice, localInvoice } = await generateAndSyncWorkflowInvoice(
          model.generateInvoiceInput,
          { localCustomerId: ctr.schoolCustomerId }
        );
        linkContractDepositInvoice(ctr.id, {
          invoiceId: localInvoice.id,
          backendInvoiceId: apiInvoice.id,
          invoiceNumber: apiInvoice.invoiceNumber,
        });
        triggerShortcutNotice(`Generated Invoice ${apiInvoice.invoiceNumber} for ${ctr.contractNumber}`);
        const preview = await documentsApi.getDocumentPreview('invoice', apiInvoice.id);
        openDocumentPreview(mapApiPreviewToModel(preview, currency));
        return;
      }

      // Workspace Exam Batch
      if (doc.kind === 'exam_batch' && doc.workspaceRef?.examPaperIds) {
        const papers = examPapers.filter(
          p => doc.workspaceRef!.examPaperIds!.includes(p.id) && p.status !== 'invoiced'
        );
        if (papers.length === 0) return;
        const cust = customers.find(c => c.id === papers[0].schoolCustomerId);
        const model = mapExamBatchToPreviewModel({
          papers,
          customer: cust,
          companyProfile,
          companyNameOverride: activeCompany?.name,
          includeCosts: canReadCosts,
        });
        if (!model.generateInvoiceInput) return;
        const { apiInvoice, localInvoice } = await generateAndSyncWorkflowInvoice(
          model.generateInvoiceInput,
          { localCustomerId: papers[0].schoolCustomerId }
        );
        linkExamPapersInvoice(
          papers.map(p => p.id),
          {
            invoiceId: localInvoice.id,
            backendInvoiceId: apiInvoice.id,
            invoiceNumber: apiInvoice.invoiceNumber,
          }
        );
        triggerShortcutNotice(`Generated Exam Invoice ${apiInvoice.invoiceNumber}`);
        const preview = await documentsApi.getDocumentPreview('invoice', apiInvoice.id);
        openDocumentPreview(mapApiPreviewToModel(preview, currency));
        return;
      }

      // Workspace Quick Print Job
      if (doc.kind === 'printing_job' && doc.workspaceRef?.quickPrintJobId) {
        const job = quickPrintJobs.find(j => j.id === doc.workspaceRef!.quickPrintJobId);
        if (!job) return;
        const cust = job.customerId ? customers.find(c => c.id === job.customerId) : undefined;
        const model = mapQuickPrintToPreviewModel({
          job,
          customer: cust,
          companyProfile,
          companyNameOverride: activeCompany?.name,
          includeCosts: canReadCosts,
        });
        if (!model.generateInvoiceInput) return;
        const { apiInvoice, localInvoice } = await generateAndSyncWorkflowInvoice(
          model.generateInvoiceInput,
          { localCustomerId: job.customerId }
        );
        linkQuickPrintInvoice(job.id, {
          invoiceId: localInvoice.id,
          backendInvoiceId: apiInvoice.id,
          invoiceNumber: apiInvoice.invoiceNumber,
        });
        triggerShortcutNotice(`Generated Invoice ${apiInvoice.invoiceNumber} for ${job.jobNumber}`);
        const preview = await documentsApi.getDocumentPreview('invoice', apiInvoice.id);
        openDocumentPreview(mapApiPreviewToModel(preview, currency));
        return;
      }

      // Postgres Contract / Exam Batch / Printing Job
      if (doc.source === 'postgres' && typeof doc.id === 'number') {
        const { invoice: apiInvoice } = await documentsApi.generateWorkflowInvoice({
          sourceKind:
            doc.kind === 'contract'
              ? 'contract'
              : doc.kind === 'exam_batch'
              ? 'exam_batch'
              : doc.kind === 'printing_job'
              ? 'quick_print'
              : 'custom',
          sourceRef: doc.documentNumber,
          customerId: typeof doc.counterpartyId === 'number' ? doc.counterpartyId : undefined,
          customerName: doc.counterpartyName,
          notes: `Generated from ${doc.documentNumber}: ${doc.title}`,
          lines: [
            {
              description: `${doc.documentNumber}: ${doc.title}`,
              quantity: 1,
              rate: doc.amount > 0 ? doc.amount : 0,
              taxable: false,
            },
          ],
          postgresContractId: doc.kind === 'contract' ? doc.id : undefined,
          postgresExamBatchId: doc.kind === 'exam_batch' ? doc.id : undefined,
          postgresPrintingJobId: doc.kind === 'printing_job' ? doc.id : undefined,
        });
        triggerShortcutNotice(`Generated Invoice ${apiInvoice.invoiceNumber}`);
        await loadDocuments();
        const preview = await documentsApi.getDocumentPreview('invoice', apiInvoice.id);
        openDocumentPreview(mapApiPreviewToModel(preview, currency));
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Invoice generation failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleConvertQuoteToSalesOrder = async (doc: UnifiedDocumentRecord) => {
    if (doc.source !== 'postgres' || (doc.kind !== 'quote' && doc.kind !== 'estimate') || typeof doc.id !== 'number') {
      return;
    }
    setBusyId(doc.uid);
    setErrorMsg(null);
    try {
      const { quoteApi } = await import('../../services/quoteApi');
      if (doc.status === 'sent') {
        await quoteApi.setStatus(Number(doc.id), 'accepted');
      }
      const res = await quoteApi.convertToSalesOrder(Number(doc.id));
      const so = (res as any)?.salesOrder;
      triggerShortcutNotice(`Converted ${doc.documentNumber} → Sales Order ${so?.salesOrderNumber || ''}`.trim());
      await loadDocuments();
      if (so?.id) {
        openSalesOrderRecord(Number(so.id));
        setCurrentView('sales-orders');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Sales order conversion failed');
      await loadDocuments().catch(() => undefined);
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenLinkedInvoice = async (doc: UnifiedDocumentRecord) => {
    setBusyId(doc.uid);
    try {
      if (typeof doc.linkedInvoiceId === 'number') {
        const preview = await documentsApi.getDocumentPreview('invoice', doc.linkedInvoiceId);
        openDocumentPreview(mapApiPreviewToModel(preview, currency));
        return;
      }
      if (typeof doc.linkedInvoiceId === 'string') {
        const local = getInvoiceById(doc.linkedInvoiceId);
        if (local) {
          const cust = customers.find(c => c.id === local.customerId);
          openDocumentPreview(
            mapLocalInvoiceToPreviewModel({
              invoice: local,
              customer: cust,
              companyProfile,
              companyNameOverride: activeCompany?.name,
            })
          );
        }
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load linked invoice');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteAttachment = async (doc: UnifiedDocumentRecord) => {
    if (!doc.fileInfo) return;
    setBusyId(doc.uid);
    setErrorMsg(null);
    try {
      await documentsApi.deleteAttachment(doc.fileInfo.attachmentId);
      triggerShortcutNotice(`Removed ${doc.fileInfo.originalName} from All Documents`);
      await loadDocuments();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to delete attachment');
    } finally {
      setBusyId(null);
    }
  };

  const buildDocActionContext = (doc: UnifiedDocumentRecord, pendingId?: string | null): ActionEligibilityContext<UnifiedDocumentRecord> => ({
    authenticated,
    permissions,
    role: activeCompany?.role || null,
    companyId: activeCompany?.id ?? null,
    moduleKey: 'documents',
    entityType: doc.kind,
    record: doc,
    recordStatus: doc.status,
    pendingActionIds: pendingId ? [pendingId] : [],
  });

  const buildDocActionDefinitions = (doc: UnifiedDocumentRecord): AdvancedActionDefinition<UnifiedDocumentRecord>[] => {
    const defs: AdvancedActionDefinition<UnifiedDocumentRecord>[] = [
      {
        id: 'doc.preview-print',
        label: 'Open Print Preview',
        icon: <Printer className="w-3.5 h-3.5 text-slate-600" />,
        group: 'view',
        groupLabel: 'Document',
        requiredPermission: 'documents:read',
        execute: async () => { await handlePreviewDocument(doc); },
      },
    ];
    if (doc.canGenerateInvoice && canWriteInvoices) {
      defs.push({
        id: 'doc.generate-invoice',
        label: (doc.kind === 'estimate' || doc.kind === 'quote') ? 'Convert Quote to Invoice' : 'Generate Invoice',
        icon: <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />,
        group: 'process',
        groupLabel: 'Actions',
        requiredPermission: 'invoices:write',
        execute: async () => { await handleGenerateInvoiceFromRow(doc); },
      });
    }
    if (
      doc.source === 'postgres' &&
      (doc.kind === 'quote' || doc.kind === 'estimate') &&
      ['sent', 'accepted'].includes(doc.status) &&
      canWriteQuotes
    ) {
      defs.push({
        id: 'doc.convert-quote-so',
        label: 'Convert Quote to Sales Order',
        icon: <ShoppingCart className="w-3.5 h-3.5 text-teal-600" />,
        group: 'process',
        groupLabel: 'Actions',
        requiredPermission: 'estimates:write',
        execute: async () => { await handleConvertQuoteToSalesOrder(doc); },
      });
    }
    if (doc.linkedInvoiceId && doc.kind !== 'invoice') {
      defs.push({
        id: 'doc.view-linked-invoice',
        label: `Preview Linked Invoice${doc.linkedInvoiceNumber ? ` (${doc.linkedInvoiceNumber})` : ''}`,
        icon: <ExternalLink className="w-3.5 h-3.5 text-blue-600" />,
        group: 'view',
        groupLabel: 'Document',
        requiredPermission: 'invoices:read',
        execute: async () => { await handleOpenLinkedInvoice(doc); },
      });
    }
    if (doc.fileInfo) {
      defs.push({
        id: 'doc.download-file',
        label: 'Download File',
        icon: <Download className="w-3.5 h-3.5 text-blue-600" />,
        group: 'view',
        groupLabel: 'File',
        requiredPermission: 'documents:read',
        execute: async () => { await documentsApi.downloadAttachment(doc.fileInfo!.attachmentId, doc.fileInfo!.originalName); },
      });
      if (canWriteAttachments) {
        defs.push({
          id: 'doc.delete-file',
          label: 'Delete File from Vault',
          icon: <Trash2 className="w-3.5 h-3.5 text-rose-600" />,
          group: 'danger',
          groupLabel: 'Sensitive operations',
          destructive: true,
          risk: 'destructive',
          requiredPermission: 'attachments:write',
          confirmation: { title: `Delete ${doc.fileInfo.originalName}`, message: 'Delete this file from the vault?', confirmLabel: 'Delete', destructive: true },
          execute: async () => { await handleDeleteAttachment(doc); },
        });
      }
    }

    // Module 9: Document control
    defs.push({
      id: 'doc.view-versions',
      label: 'View Version/Control History',
      icon: <FileText className="w-3.5 h-3.5 text-slate-600" />,
      group: 'view',
      groupLabel: 'Controls',
      requiredPermission: 'documents:control:read',
      execute: async () => {
        const entityType = doc.kind === 'attachment' ? 'attachment' : doc.kind;
        const entityId = Number(doc.id || doc.fileInfo?.attachmentId || 0);
        const versions = await commercialApi.listDocumentVersions(entityType, entityId);
        triggerShortcutNotice(versions.length ? `${versions.length} version/control record(s) found` : 'No version/control records found');
      },
    });
    if (doc.fileInfo?.attachmentId) {
      defs.push({
        id: 'doc.approve',
        label: 'Approve Document',
        icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />,
        group: 'process',
        groupLabel: 'Controls',
        requiredPermission: 'documents:control:write',
        execute: async () => {
          await commercialApi.approveDocument(doc.fileInfo!.attachmentId, true, 'Approved from All Documents');
          triggerShortcutNotice('Document approved');
        },
      });
      defs.push({
        id: 'doc.set-retention',
        label: 'Set Retention Date',
        icon: <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />,
        group: 'process',
        groupLabel: 'Controls',
        requiredPermission: 'documents:control:write',
        execute: async () => {
          const date = await appDialog.prompt({
            title: 'Set Document Retention Date',
            message: 'Choose a retention expiry date, or leave blank to clear retention.',
            label: 'Retention until',
            inputType: 'date',
          });
          if (date === null) return;
          await commercialApi.setDocumentRetention(doc.fileInfo!.attachmentId, date || null);
          triggerShortcutNotice('Document retention updated');
        },
      });
    }
    return defs;
  };

  const renderDocActions = (doc: UnifiedDocumentRecord) => {
    const defs = buildDocActionDefinitions(doc);
    const ctx = buildDocActionContext(doc, null);
    const resolved = resolveActions(defs, ctx);
    if (resolved.length === 0) return null;
    return (
      <AdvancedActionsMenu<UnifiedDocumentRecord>
        label={`Document actions for ${doc.documentNumber}`}
        actions={resolved}
        executionContext={ctx}
        idempotencyRecordKey={doc.uid}
        notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
        onExecuteAction={async (action) => {
          const def = action.definition;
          if (typeof def.execute === 'function') {
            await def.execute(ctx, { notify: (m, t) => triggerShortcutNotice(m, t) });
          }
        }}
      />
    );
  };

  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const MAX_BYTES = 10 * 1024 * 1024;
    if (file.size > MAX_BYTES) {
      setErrorMsg(`File is too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Max 10 MB.`);
      e.target.value = '';
      return;
    }
    setUploadFileName(file.name);
    setUploadContentType(file.type || 'application/octet-stream');
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      setUploadBase64(base64);
    };
    reader.readAsDataURL(file);
  };

  const handleSubmitUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFileName || !uploadBase64) return;
    setUploading(true);
    setErrorMsg(null);
    try {
      await documentsApi.uploadAttachment({
        fileName: uploadFileName,
        contentType: uploadContentType,
        entityType: uploadEntityType,
        entityId: Math.max(1, parseInt(uploadEntityId, 10) || 1),
        contentBase64: uploadBase64,
        notes: uploadNotes.trim() || undefined,
      });
      triggerShortcutNotice(`Uploaded ${uploadFileName} to Company Vault`);
      setIsUploadOpen(false);
      setUploadFileName('');
      setUploadBase64('');
      setUploadNotes('');
      await loadDocuments();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const categoryTabs: Array<{ id: 'all' | UnifiedDocumentCategory; label: string; badge: number }> = [
    { id: 'all', label: 'All Documents', badge: counts.all },
    { id: 'sales', label: 'Invoices & Receipts', badge: counts.sales },
    { id: 'quotes', label: 'Quotations & Estimates', badge: counts.quotes },
    { id: 'contracts_exams', label: 'Contracts & Exams', badge: counts.contracts_exams },
    ...(canReadBills
      ? [{ id: 'purchasing' as const, label: 'Bills & Purchasing', badge: counts.purchasing }]
      : []),
    { id: 'files', label: 'Uploaded Files', badge: counts.files },
  ];

  const densityPad = tableDensity === 'compact' ? 'py-1.5' : '';

  return (
    <PageShell>
      {/* Header */}
      <PageHeader
        title="All Documents & File Vault"
        subtitle="Unified repository of Invoices, Sales Receipts, Estimates, School Contracts, Examination Sheets, Vendor Bills, and Uploaded Files."
        icon={<FileText className="h-5 w-5" />}
        actions={
          canWriteAttachments ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setIsSecureUploadOpen(true)}
                icon={<ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />}
              >
                Secure Upload
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => setIsUploadOpen(true)}
                icon={<Upload className="h-3.5 w-3.5" />}
              >
                Upload &amp; Attach Document
              </Button>
            </>
          ) : undefined
        }
      />

      {errorMsg && (
        <InlineAlert tone="error" onDismiss={() => setErrorMsg(null)}>
          {errorMsg}
        </InlineAlert>
      )}

      {/* KPI Strip */}
      <div className="kpi-strip">
        <MetricTile
          compact
          label="Total Indexed Documents"
          value={counts.all}
          hint="Company-isolated ledger & vault"
          tone="blue"
          icon={<FolderOpen className="h-4 w-4" />}
        />
        <MetricTile
          compact
          label="Invoices & Receipts Value"
          value={formatCurrency(salesTotalValue, currency)}
          hint={`${counts.sales} commercial documents`}
          tone="emerald"
          icon={<FileText className="h-4 w-4" />}
        />
        <MetricTile
          compact
          label="Contracts & Exam Sheets"
          value={contractsAndExamsCount}
          hint="Ready for preview & invoicing"
          tone="blue"
          icon={<BookOpen className="h-4 w-4" />}
        />
        <MetricTile
          compact
          label="Uploaded Vault Files"
          value={vaultFilesCount}
          hint="PDFs, scans, snapshots & files"
          tone="amber"
          icon={<Paperclip className="h-4 w-4" />}
        />
      </div>

      {/* Unified Documents Register */}
      <div className="register-shell">
        <div className="register-toolbar justify-between gap-3">
          <Tabs
            tabs={categoryTabs}
            value={categoryFilter}
            onChange={setCategoryFilter}
            ariaLabel="Document categories"
          />

          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <select
              aria-label="Filter by document type"
              value={kindFilter}
              onChange={e => setKindFilter(e.target.value as any)}
              className="app-input w-auto"
            >
              <option value="all">All Document Types</option>
              {Object.entries(KIND_LABELS).map(([k, label]) => {
                if (!canReadBills && (k === 'bill' || k === 'purchase_order')) return null;
                return (
                  <option key={k} value={k}>
                    {label}
                  </option>
                );
              })}
            </select>

            <div className="relative flex-1 sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
              <input
                type="text"
                aria-label="Search documents"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search doc #, title, school, customer..."
                className="app-input pl-8"
              />
            </div>
          </div>
        </div>

        <ContentReveal
          loading={loading && pgDocuments.length === 0}
          fallback={<LoadingState label="Loading unified document index…" />}
          revealKey={`${categoryFilter}-${isCompactCardLayout ? 'mobile' : 'table'}`}
        >
        {filteredDocuments.length === 0 ? (
          <EmptyState
            title="No documents match the current filter"
            description="Adjust the category tab, document type filter, or search text."
            icon={<FolderOpen className="h-5 w-5" />}
          />
        ) : isCompactCardLayout ? (
          <div className="compact-txn-list p-3">
            {filteredDocuments.map(doc => {
              const isBusy = busyId === doc.uid;
              return (
                <CompactTransactionCard
                  key={doc.uid}
                  recordId={doc.uid}
                  muted={isCompactMutedStatus(doc.status)}
                  onClick={() => setDetailDoc(doc)}
                  primaryId={doc.documentNumber}
                  badge={
                    <CompactStatusPill tone={getCompactStatusTone(doc.status)}>
                      {formatStatusLabel(doc.status)}
                    </CompactStatusPill>
                  }
                  currencyTag={doc.currencyCode && doc.currencyCode !== currency ? doc.currencyCode : null}
                  amount={
                    doc.kind === 'attachment' && doc.fileInfo
                      ? `${(doc.fileInfo.sizeBytes / 1024).toFixed(1)} KB`
                      : formatCurrency(doc.amount || 0, currency)
                  }
                  amountTone={getCompactAmountTone(doc.status)}
                  subtitle={doc.title}
                  meta={
                    <CompactTxnMeta
                      items={[
                        formatCompactTxnDate(doc.documentDate),
                        doc.counterpartyName,
                        KIND_LABELS[doc.kind],
                        doc.linkedInvoiceNumber ? `Linked Invoice ${doc.linkedInvoiceNumber}` : null,
                      ]}
                    />
                  }
                  actions={
                    <div className="inline-flex items-center gap-1.5" onClick={e => e.stopPropagation()}>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => handlePreviewDocument(doc)}
                        loading={isBusy}
                        icon={<Eye className="h-3 w-3 text-brand-600 dark:text-brand-300" />}
                      >
                        Preview
                      </Button>
                      {renderDocActions(doc)}
                    </div>
                  }
                />
              );
            })}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>DOCUMENT #</th>
                  <th>TYPE</th>
                  <th>TITLE &amp; REFERENCE</th>
                  <th>COUNTERPARTY</th>
                  <th>DATE</th>
                  <th className="numeric-cell">AMOUNT</th>
                  <th className="text-center">STATUS</th>
                  <th className="text-right">ACTIONS</th>
                </tr>
              </thead>
              <tbody>
                {filteredDocuments.map(doc => {
                  const isBusy = busyId === doc.uid;
                  return (
                    <tr
                      key={doc.uid}
                      onClick={() => setDetailDoc(doc)}
                      className="cursor-pointer transition-colors hover:bg-slate-50 dark:hover:bg-white/[0.04]"
                    >
                      <td className={`${densityPad} font-mono font-bold whitespace-nowrap text-brand-700 dark:text-brand-300`} onClick={(e) => e.stopPropagation()}>
                        <RecordNumberLink
                          number={doc.documentNumber}
                          showIcon={doc.kind !== 'attachment'}
                          title={doc.kind === 'attachment' ? `Preview ${doc.documentNumber}` : `Open list & highlight ${doc.documentNumber}`}
                          onClick={() => {
                            if (doc.kind === 'attachment' || doc.kind === 'printing_job') {
                              void handlePreviewDocument(doc);
                              return;
                            }
                            navigateByRecordReference({
                              number: doc.documentNumber,
                              recordId: typeof doc.id === 'number' ? doc.id : undefined,
                              recordType: doc.kind,
                              setCurrentView,
                            });
                          }}
                        />
                      </td>
                      <td className={`${densityPad} whitespace-nowrap text-slate-600 dark:text-slate-300`}>
                        {KIND_LABELS[doc.kind]}
                      </td>
                      <td className={`${densityPad} max-w-xs`}>
                        <div className="truncate font-semibold text-slate-900 dark:text-white">
                          {doc.title}
                        </div>
                        {(doc.linkedInvoiceNumber || doc.notes) && (
                          <div className="truncate text-2xs text-slate-500 dark:text-slate-400">
                            {doc.linkedInvoiceNumber ? (
                              <span>
                                Linked Invoice:{' '}
                                <RecordNumberLink
                                  number={doc.linkedInvoiceNumber}
                                  showIcon
                                  onClick={() =>
                                    navigateByRecordReference({
                                      number: doc.linkedInvoiceNumber,
                                      recordId: typeof doc.linkedInvoiceId === 'number' ? doc.linkedInvoiceId : undefined,
                                      recordType: 'invoice',
                                      setCurrentView,
                                    })
                                  }
                                />
                              </span>
                            ) : (
                              doc.notes
                            )}
                          </div>
                        )}
                      </td>
                      <td className={`${densityPad} font-medium text-slate-800 dark:text-slate-200`}>
                        {doc.counterpartyName}
                      </td>
                      <td className={`${densityPad} font-mono whitespace-nowrap tabular-nums text-slate-500 dark:text-slate-400`}>
                        {doc.documentDate}
                      </td>
                      <td className={`${densityPad} numeric-cell font-mono font-bold text-slate-900 dark:text-white`}>
                        {doc.kind === 'attachment' && doc.fileInfo
                          ? `${(doc.fileInfo.sizeBytes / 1024).toFixed(1)} KB`
                          : formatCurrency(doc.amount || 0, currency)}
                      </td>
                      <td className={`${densityPad} text-center`}>
                        <StatusBadge tone={getStatusTone(doc.status)}>
                          {formatStatusLabel(doc.status)}
                        </StatusBadge>
                      </td>
                      <td className={`${densityPad} text-right whitespace-nowrap`} onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => handlePreviewDocument(doc)}
                            loading={isBusy}
                            icon={<Eye className="h-3 w-3 text-brand-600 dark:text-brand-300" />}
                          >
                            Preview
                          </Button>

                          {renderDocActions(doc)}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        </ContentReveal>
      </div>

      {/* Upload & Attach Document Modal */}
      {isUploadOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-label="Document preview" className="modal-themed flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-[18px] border border-slate-200 bg-white shadow-[0_30px_80px_rgba(8,40,38,0.28)] dark:border-white/10 dark:bg-slate-900">
            <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-[22px] py-4 dark:border-white/10">
              <div className="flex min-w-0 items-start gap-3">
                <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
                  <Upload className="h-5 w-5" strokeWidth={1.8} />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[22px] leading-tight tracking-[0.2px]">Upload a Document</h2>
                  <p className="mt-0.5 text-caption leading-relaxed opacity-80">
                    Store a file in the company vault and link it to a record
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsUploadOpen(false)}
                aria-label="Close"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] text-white transition-colors"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSubmitUpload} className="space-y-4 p-5 text-body">
              <div>
                <label className="app-label">
                  Select a file (PDF, image, CSV, text or Word) <span className="text-rose-600">*</span>
                </label>
                <input
                  type="file"
                  onChange={handleFileSelected}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-caption dark:border-white/10 dark:bg-white/[0.03]"
                  required
                />
                {uploadFileName && (
                  <div className="mt-1 font-mono text-2xs text-emerald-700 dark:text-emerald-400">
                    Ready to upload: {uploadFileName} ({uploadContentType})
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="app-label">Link to module</label>
                  <select
                    value={uploadEntityType}
                    onChange={e => setUploadEntityType(e.target.value)}
                    className="app-input"
                  >
                    <option value="company_vault">General company vault</option>
                    <option value="printing_contract">School printing contract</option>
                    <option value="exam_batch">Examination batch</option>
                    <option value="invoice">Invoice / sales receipt</option>
                    <option value="estimate">Quote / estimate</option>
                    <option value="bill">Vendor bill</option>
                  </select>
                </div>

                <div>
                  <label className="app-label">Record reference ID</label>
                  <input
                    type="number"
                    min="1"
                    value={uploadEntityId}
                    onChange={e => setUploadEntityId(e.target.value)}
                    className="app-input font-mono"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="app-label">Description or notes</label>
                <input
                  type="text"
                  value={uploadNotes}
                  onChange={e => setUploadNotes(e.target.value)}
                  placeholder="e.g. Signed 2026 school printing agreement scan"
                  className="app-input"
                />
              </div>

              <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-white/10">
                <span className="modal-status">Files are immutable once stored</span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setIsUploadOpen(false)}
                    className="btn btn-secondary modal-btn-secondary"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={uploading || !uploadBase64}
                    className="btn modal-btn-primary"
                  >
                    {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Receipt className="w-3.5 h-3.5" />}
                    <span>Save to Documents</span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Secure multi-format upload modal (PDF / PNG / JPEG, server-validated) */}
      <SecureUploadModal
        open={isSecureUploadOpen}
        onClose={() => setIsSecureUploadOpen(false)}
        onUploaded={async () => {
          await loadDocuments();
        }}
      />

      <TransactionDetailDrawer
        open={Boolean(detailDoc)}
        onClose={() => setDetailDoc(null)}
        backLabel="All Documents"
        title={detailDoc ? `${KIND_LABELS[detailDoc.kind as keyof typeof KIND_LABELS] || 'Document'} ${detailDoc.documentNumber}` : 'Document'}
        number={detailDoc?.documentNumber}
        typeLabel={detailDoc ? KIND_LABELS[detailDoc.kind as keyof typeof KIND_LABELS] : undefined}
        subtitle={detailDoc ? `${detailDoc.counterpartyName || '—'} · ${detailDoc.documentDate || '—'}` : undefined}
        statusBadge={
          detailDoc ? (
            <StatusBadge tone={getStatusTone(detailDoc.status)}>
              {formatStatusLabel(detailDoc.status)}
            </StatusBadge>
          ) : null
        }
        onPrint={detailDoc ? () => void handlePreviewDocument(detailDoc) : undefined}
        onOpenFull={
          detailDoc && detailDoc.kind !== 'attachment' && detailDoc.kind !== 'printing_job'
            ? () => {
                const target = detailDoc;
                setDetailDoc(null);
                navigateByRecordReference({
                  number: target.documentNumber,
                  recordId: typeof target.id === 'number' ? target.id : undefined,
                  recordType: target.kind,
                  setCurrentView,
                });
              }
            : undefined
        }
        sendPayload={
          detailDoc
            ? {
                documentType: KIND_LABELS[detailDoc.kind as keyof typeof KIND_LABELS] || 'Document',
                documentNumber: detailDoc.documentNumber,
                title: detailDoc.title,
                documentKind: detailDoc.kind,
                documentId: typeof detailDoc.id === 'number' ? detailDoc.id : undefined,
                sourceModule: 'all_documents_drawer',
                recipientName: detailDoc.counterpartyName || undefined,
                amountLabel:
                  detailDoc.kind === 'attachment' && detailDoc.fileInfo
                    ? `${(detailDoc.fileInfo.sizeBytes / 1024).toFixed(1)} KB`
                    : formatCurrency(detailDoc.amount || 0, currency),
                statusLabel: formatStatusLabel(detailDoc.status),
                dateLabel: detailDoc.documentDate,
                summaryText: detailDoc.notes || undefined,
              }
            : null
        }
        sections={
          detailDoc
            ? [
                {
                  key: 'details',
                  title: 'Document overview',
                  fields: [
                    { label: 'Title', value: detailDoc.title || '—', span: 4 },
                    { label: 'Document #', value: detailDoc.documentNumber, mono: true },
                    { label: 'Category', value: KIND_LABELS[detailDoc.kind as keyof typeof KIND_LABELS] || detailDoc.kind },
                    { label: 'Date', value: detailDoc.documentDate || '—', mono: true },
                    {
                      label: detailDoc.kind === 'attachment' ? 'File Size' : 'Amount',
                      value:
                        detailDoc.kind === 'attachment' && detailDoc.fileInfo
                          ? `${(detailDoc.fileInfo.sizeBytes / 1024).toFixed(1)} KB`
                          : formatCurrency(detailDoc.amount || 0, currency),
                      mono: true,
                      tone: 'teal',
                    },
                    ...(detailDoc.notes ? [{ label: 'Notes', value: detailDoc.notes, span: 4 as const }] : []),
                  ],
                },
                {
                  key: 'party',
                  title: 'Counterparty & links',
                  fields: [
                    { label: 'Party', value: detailDoc.counterpartyName || '—', span: 2 },
                    { label: 'Status', value: formatStatusLabel(detailDoc.status), span: 2 },
                    ...(detailDoc.linkedInvoiceNumber
                      ? [{ label: 'Linked Invoice', value: detailDoc.linkedInvoiceNumber, mono: true, span: 2 as const }]
                      : []),
                  ],
                },
              ]
            : []
        }
      />
    </PageShell>
  );
};
