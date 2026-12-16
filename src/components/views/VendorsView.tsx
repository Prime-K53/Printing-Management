import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAccounting } from '../../context/AccountingContext';
import { downloadSafeCsv } from '../../utils/csv';
import { useAuth } from '../../context/AuthContext';
import { ACCOUNTING_UPDATED_EVENT } from '../../services/accountingApi';
import {
  ApiBill,
  ApiVendor,
  ApiVendorApProfile,
  ApiVendorStatementSummary,
  commercialApi,
} from '../../services/commercialApi';
import { AttachmentItem, documentsApi } from '../../services/documentsApi';
import { mapApiPreviewToModel } from '../../types/documents';
import { formatCurrency } from '../../utils/currency';
import {
  OPEN_VENDOR_EVENT,
  consumePendingVendor,
  navigateByRecordReference,
  openBillRecord,
} from '../../services/recordNavigation';
import { RecordNumberLink } from '../common/RecordNumberLink';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import {
  Button,
  EmptyState,
  FormField,
  InlineAlert,
  LoadingState,
  MetricTile,
  CompactEntityCard,
  CompactEntityContactActions,
  CompactStatusPill,
  CompactTransactionCard,
  CompactTxnMeta,
  formatCompactTxnDate,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  PageShell,
  StatusBadge,
  Tabs,
  PageHeader,
  type Tone,
} from '../common/ui';
import { SecureUploadModal } from '../modals/SecureUploadModal';
import { SendDocumentModal, type SendDocumentPayload } from '../modals/SendDocumentModal';
import { ExcelImportModal } from '../modals/ExcelImportModal';
import { excelApi } from '../../services/excelApi';
import { generatePdfFileFromPrimeDoc } from '../../services/whatsappDelivery';
import { AdvancedActionsMenu } from '../actions/AdvancedActionsMenu';
import { resolveActions } from '../../actions/evaluateActions';
import type { ActionEligibilityContext, AdvancedActionDefinition } from '../../actions/types';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Building2,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileText,
  FolderOpen,
  Hash,
  Landmark,
  Loader2,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Plus,
  Printer,
  Save,
  Search,
  Send,
  Shield,
  Star,
  Upload,
  User,
} from 'lucide-react';

type VendorStatus = 'active' | 'inactive' | 'on_hold' | 'blocked';
type ListFilter = 'all' | 'active' | 'preferred' | 'hold';
type DetailTab = 'bills' | 'open' | 'aging' | 'statements';

const STATUS_META: Record<VendorStatus, { label: string; tone: Tone; help: string }> = {
  active: {
    label: 'Active',
    tone: 'success',
    help: 'POs, bills and payments are allowed.',
  },
  inactive: {
    label: 'Inactive',
    tone: 'neutral',
    help: 'No new POs, bills or payments. History is retained.',
  },
  on_hold: {
    label: 'Payment Hold',
    tone: 'warning',
    help: 'POs and bills may be recorded, but payments are blocked until released.',
  },
  blocked: {
    label: 'Blocked',
    tone: 'danger',
    help: 'No new POs, bills or payments until the supplier is released.',
  },
};

const emptyEditForm = {
  email: '',
  phone: '',
  address: '',
  taxId: '',
  vendorCategory: 'goods',
  isPreferred: false,
  bankName: '',
  bankAccountName: '',
  bankAccountNumber: '',
  bankBranch: '',
  notes: '',
};

function initialsFor(name: string): string {
  const parts = String(name || 'V').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'VN';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function billPaymentTone(b: ApiBill, today: string): { label: string; tone: Tone } {
  if (b.status === 'voided') return { label: 'Voided', tone: 'neutral' };
  if (b.balanceDue <= 0 || b.status === 'paid') return { label: 'Paid', tone: 'success' };
  if (b.dueDate && b.dueDate < today) return { label: 'Overdue', tone: 'danger' };
  if (b.amountPaid > 0 && b.balanceDue > 0) return { label: 'Partial', tone: 'warning' };
  return { label: 'Unpaid', tone: 'warning' };
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export const VendorsView: React.FC = () => {
  const {
    companyProfile,
    setCurrentView,
    triggerShortcutNotice,
    setIsNewVendorOpen,
    openPrimePreview,
    openDocumentPreview,
    activeFinancialYear,
    setActiveFinancialYearId,
  } = useAccounting();
  const { activeCompany, hasPermission, authenticated, permissions } = useAuth();
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200;
  const currency = companyProfile.currency || 'K';
  const canWrite = hasPermission('vendors:write');
  const canSendStatements = hasPermission('statements:send');
  const canUpload = hasPermission('attachments:write');

  const [vendors, setVendors] = useState<ApiVendor[]>([]);
  const [bills, setBills] = useState<ApiBill[]>([]);
  const [selectedVendorId, setSelectedVendorId] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<'list' | 'detail'>('list');

  // Directory filters, pagination, and hover card
  const [searchQuery, setSearchQuery] = useState('');
  const [listFilter, setListFilter] = useState<ListFilter>('all');
  const [listPage, setListPage] = useState(1);
  const LIST_PAGE_SIZE = 15;
  const [hoveredVendor, setHoveredVendor] = useState<ApiVendor | null>(null);
  const [hoverPos, setHoverPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const hoverTimerRef = useRef<number | null>(null);
  const hoverRafRef = useRef<number | null>(null);
  const hoveredVendorIdRef = useRef<number | null>(null);
  const hoverCursorRef = useRef<{ x: number; y: number } | null>(null);
  const hoverCardRef = useRef<HTMLDivElement | null>(null);

  const [loading, setLoading] = useState(true);
  const [profileLoading, setProfileLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [importExcelOpen, setImportExcelOpen] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);

  const handleExportExcel = useCallback(async () => {
    setErrorMsg(null);
    setExportingExcel(true);
    try {
      await excelApi.exportEntity('vendors');
      triggerShortcutNotice('Exported vendors to Excel (.xlsx).', 'success');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to export vendors to Excel.');
    } finally {
      setExportingExcel(false);
    }
  }, [triggerShortcutNotice]);

  // Detail state
  const [profile, setProfile] = useState<ApiVendorApProfile | null>(null);
  const [statements, setStatements] = useState<ApiVendorStatementSummary[]>([]);
  const [vendorAttachments, setVendorAttachments] = useState<AttachmentItem[]>([]);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [sendStatementDoc, setSendStatementDoc] = useState<SendDocumentPayload | null>(null);

  const [detailTab, setDetailTab] = useState<DetailTab>('bills');
  const [billSearch, setBillSearch] = useState('');
  const [billSort, setBillSort] = useState<'date_desc' | 'date_asc' | 'total_desc' | 'balance_desc'>('date_desc');
  const [billPage, setBillPage] = useState(1);
  const BILL_PAGE_SIZE = 8;

  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const actionsMenuRef = useRef<HTMLDivElement | null>(null);

  const [statusDraft, setStatusDraft] = useState<VendorStatus>('active');
  const [period, setPeriod] = useState({ start: '', end: '' });
  const [openingForm, setOpeningForm] = useState({ amount: '', date: new Date().toISOString().slice(0, 10) });
  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState(emptyEditForm);
  const [statementData, setStatementData] = useState<any | null>(null);

  const todayStr = useMemo(() => new Date().toISOString().slice(0, 10), []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [vs, bs] = await Promise.all([commercialApi.listVendors(), commercialApi.listBills()]);
      setVendors(vs);
      setBills(bs);
      setSelectedVendorId(prev => (prev && vs.some(v => v.id === prev) ? prev : vs[0]?.id ?? null));
    } catch (err: any) {
      const msg = err?.message || 'Unable to load suppliers';
      setErrorMsg(msg);
      triggerShortcutNotice(msg, 'error', { actionLabel: 'Retry', onAction: () => { void loadData(); } });
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id, triggerShortcutNotice]);

  const loadVendorDetail = useCallback(async (vendorId: number) => {
    setProfileLoading(true);
    try {
      const [prof, stmts, atts] = await Promise.all([
        commercialApi.getVendorApProfile(vendorId),
        commercialApi.listVendorStatements(vendorId),
        documentsApi.listAttachments('vendor', vendorId).catch(() => [] as AttachmentItem[]),
      ]);
      setProfile(prof);
      setStatements(stmts);
      setVendorAttachments(atts);
      setStatusDraft(prof.status);
      setEditForm({
        email: prof.email,
        phone: prof.phone,
        address: prof.address,
        taxId: prof.taxId,
        vendorCategory: prof.vendorCategory,
        isPreferred: prof.isPreferred,
        bankName: prof.bankName,
        bankAccountName: prof.bankAccountName,
        bankAccountNumber: prof.bankAccountNumber,
        bankBranch: prof.bankBranch,
        notes: prof.notes,
      });
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load supplier AP profile');
    } finally {
      setProfileLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (selectedVendorId && viewMode === 'detail') {
      setEditing(false);
      loadVendorDetail(selectedVendorId);
    } else if (!selectedVendorId) {
      setProfile(null);
      setStatements([]);
      setVendorAttachments([]);
    }
  }, [selectedVendorId, viewMode, loadVendorDetail]);

  useEffect(() => {
    const onUpdated = () => {
      loadData();
      if (selectedVendorId && viewMode === 'detail') loadVendorDetail(selectedVendorId);
    };
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
  }, [loadData, loadVendorDetail, selectedVendorId, viewMode]);

  useEffect(() => {
    const applyVendor = (vendorId: number) => {
      if (vendors.some(v => v.id === vendorId)) {
        setSelectedVendorId(vendorId);
        setViewMode('detail');
      }
    };
    const onOpen = (e: Event) => {
      const id = Number((e as CustomEvent).detail?.vendorId);
      if (id) applyVendor(id);
    };
    window.addEventListener(OPEN_VENDOR_EVENT, onOpen);
    if (vendors.length > 0) {
      const pending = consumePendingVendor();
      if (pending != null) applyVendor(pending);
    }
    return () => window.removeEventListener(OPEN_VENDOR_EVENT, onOpen);
  }, [vendors]);

  useEffect(() => {
    if (!actionsMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (actionsMenuRef.current && !actionsMenuRef.current.contains(e.target as Node)) {
        setActionsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [actionsMenuOpen]);

  const billCountsByVendor = useMemo(() => {
    const map = new Map<number, { total: number; open: number; overdue: number }>();
    for (const b of bills) {
      if (b.status === 'voided') continue;
      if (
        activeFinancialYear &&
        (b.billDate < activeFinancialYear.startDate || b.billDate > activeFinancialYear.endDate)
      ) {
        continue;
      }
      const entry = map.get(b.vendorId) || { total: 0, open: 0, overdue: 0 };
      entry.total += 1;
      if (b.balanceDue > 0) {
        entry.open += 1;
        if (b.dueDate && b.dueDate < todayStr) entry.overdue += 1;
      }
      map.set(b.vendorId, entry);
    }
    return map;
  }, [bills, todayStr, activeFinancialYear]);

  const filteredVendors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return vendors.filter(v => {
      const matchesQ =
        !q ||
        v.companyName.toLowerCase().includes(q) ||
        v.name.toLowerCase().includes(q) ||
        v.taxId.toLowerCase().includes(q) ||
        v.email.toLowerCase().includes(q) ||
        (v.vendorCode || '').toLowerCase().includes(q);
      if (!matchesQ) return false;
      if (listFilter === 'active') return v.status === 'active';
      if (listFilter === 'preferred') return v.isPreferred;
      if (listFilter === 'hold') return v.status === 'on_hold' || v.status === 'blocked' || v.status === 'inactive';
      return true;
    });
  }, [vendors, searchQuery, listFilter]);

  useEffect(() => {
    setListPage(1);
  }, [searchQuery, listFilter]);

  const totalListPages = Math.max(1, Math.ceil(filteredVendors.length / LIST_PAGE_SIZE));
  const pagedVendors = filteredVendors.slice((listPage - 1) * LIST_PAGE_SIZE, listPage * LIST_PAGE_SIZE);

  const selectedVendor = vendors.find(v => v.id === selectedVendorId) || null;
  const vendorBills = useMemo(
    () =>
      selectedVendor
        ? bills.filter(
            b =>
              b.vendorId === selectedVendor.id &&
              b.status !== 'voided' &&
              (!activeFinancialYear ||
                (b.billDate >= activeFinancialYear.startDate && b.billDate <= activeFinancialYear.endDate))
          )
        : [],
    [bills, selectedVendor, activeFinancialYear]
  );
  const openBills = useMemo(() => vendorBills.filter(b => b.balanceDue > 0), [vendorBills]);

  const vendorCurrency = profile?.currencyCode || selectedVendor?.currencyCode || currency;
  const status = (profile?.status || selectedVendor?.status || 'active') as VendorStatus;

  const billBreakdown = useMemo(() => {
    let totalValue = 0;
    let paidValue = 0;
    let paidCount = 0;
    let dueValue = 0;
    let dueCount = 0;
    let overdueValue = 0;
    let overdueCount = 0;

    for (const b of vendorBills) {
      totalValue += Number(b.total || 0);
      const paidAmt = Number(b.amountPaid || 0);
      const dueAmt = Math.max(0, Number(b.balanceDue || 0));
      if (dueAmt <= 0 || b.status === 'paid') {
        paidCount += 1;
        paidValue += Number(b.total || 0);
      } else if (b.dueDate && b.dueDate < todayStr) {
        overdueCount += 1;
        overdueValue += dueAmt;
        if (paidAmt > 0) paidValue += paidAmt;
      } else {
        dueCount += 1;
        dueValue += dueAmt;
        if (paidAmt > 0) paidValue += paidAmt;
      }
    }

    const sumSegments = Math.max(0.01, paidValue + dueValue + overdueValue);
    return {
      totalValue,
      paidValue,
      paidCount,
      dueValue,
      dueCount,
      overdueValue,
      overdueCount,
      paidPct: (paidValue / sumSegments) * 100,
      duePct: (dueValue / sumSegments) * 100,
      overduePct: (overdueValue / sumSegments) * 100,
    };
  }, [vendorBills, todayStr]);

  const activeDetailBills = useMemo(() => {
    const base = detailTab === 'open' ? openBills : vendorBills;
    const q = billSearch.trim().toLowerCase();
    const filtered = base.filter(b => {
      if (!q) return true;
      return (
        b.billNumber.toLowerCase().includes(q) ||
        b.memo.toLowerCase().includes(q) ||
        b.status.toLowerCase().includes(q)
      );
    });
    return [...filtered].sort((a, b) => {
      if (billSort === 'date_asc') return a.billDate.localeCompare(b.billDate);
      if (billSort === 'total_desc') return b.total - a.total;
      if (billSort === 'balance_desc') return b.balanceDue - a.balanceDue;
      return b.billDate.localeCompare(a.billDate);
    });
  }, [detailTab, openBills, vendorBills, billSearch, billSort]);

  useEffect(() => {
    setBillPage(1);
  }, [detailTab, billSearch, billSort, selectedVendorId]);

  const totalBillPages = Math.max(1, Math.ceil(activeDetailBills.length / BILL_PAGE_SIZE));
  const pagedDetailBills = activeDetailBills.slice((billPage - 1) * BILL_PAGE_SIZE, billPage * BILL_PAGE_SIZE);

  const totalPayables = useMemo(() => vendors.reduce((sum, v) => sum + v.balance, 0), [vendors]);
  const activeCount = useMemo(() => vendors.filter(v => v.status === 'active').length, [vendors]);
  const preferredCount = useMemo(() => vendors.filter(v => v.isPreferred).length, [vendors]);
  const holdCount = useMemo(
    () => vendors.filter(v => v.status === 'on_hold' || v.status === 'blocked' || v.status === 'inactive').length,
    [vendors]
  );

  const placeHoverCardAtCursor = useCallback((x: number, y: number) => {
    const cardW = 348;
    const cardH = hoverCardRef.current?.offsetHeight || 272;
    const margin = 10;
    const offsetX = 14;
    const offsetY = 14;
    let left = x + offsetX;
    if (left + cardW > window.innerWidth - margin) left = x - cardW - offsetX;
    let top = y + offsetY;
    if (top + cardH > window.innerHeight - margin) top = y - cardH - offsetY;
    return {
      left: Math.max(margin, Math.min(left, window.innerWidth - cardW - margin)),
      top: Math.max(margin, Math.min(top, window.innerHeight - cardH - margin)),
    };
  }, []);

  const handleRowHoverEnd = useCallback(() => {
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    if (hoverRafRef.current !== null) window.cancelAnimationFrame(hoverRafRef.current);
    hoverTimerRef.current = null;
    hoverRafRef.current = null;
    hoverCursorRef.current = null;
    hoveredVendorIdRef.current = null;
    setHoveredVendor(null);
  }, []);

  useEffect(() => {
    if (!hoveredVendor) return;
    const dismissOnScroll = () => handleRowHoverEnd();
    window.addEventListener('scroll', dismissOnScroll, true);
    return () => window.removeEventListener('scroll', dismissOnScroll, true);
  }, [hoveredVendor, handleRowHoverEnd]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
      if (hoverRafRef.current !== null) window.cancelAnimationFrame(hoverRafRef.current);
    };
  }, []);

  const handleRowHoverStart = (
    v: ApiVendor,
    el: HTMLElement,
    clientX?: number,
    clientY?: number
  ) => {
    if (isMobileLayout) return;
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    if (clientX !== undefined && clientY !== undefined) {
      hoverCursorRef.current = { x: clientX, y: clientY };
    } else {
      const rect = el.getBoundingClientRect();
      hoverCursorRef.current = { x: rect.left + 80, y: rect.bottom };
    }
    hoverTimerRef.current = window.setTimeout(() => {
      hoveredVendorIdRef.current = v.id;
      const anchor = hoverCursorRef.current ?? { x: 24, y: 24 };
      setHoverPos(placeHoverCardAtCursor(anchor.x, anchor.y));
      setHoveredVendor(v);
    }, 110);
  };

  const handleRowHoverMove = (e: React.MouseEvent<HTMLElement>) => {
    const { clientX, clientY } = e;
    hoverCursorRef.current = { x: clientX, y: clientY };
    if (hoveredVendorIdRef.current === null) return;
    if (hoverRafRef.current !== null) return;
    hoverRafRef.current = window.requestAnimationFrame(() => {
      hoverRafRef.current = null;
      if (hoveredVendorIdRef.current !== null && hoverCursorRef.current) {
        setHoverPos(placeHoverCardAtCursor(hoverCursorRef.current.x, hoverCursorRef.current.y));
      }
    });
  };

  const openVendorProfile = (vendorId: number) => {
    handleRowHoverEnd();
    setSelectedVendorId(vendorId);
    setDetailTab('bills');
    setEditing(false);
    setActionsMenuOpen(false);
    setViewMode('detail');
  };

  const refreshSelected = async () => {
    await loadData();
    if (selectedVendorId) await loadVendorDetail(selectedVendorId);
  };

  const handleSaveStatus = async () => {
    if (!selectedVendorId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await commercialApi.updateVendor(selectedVendorId, { status: statusDraft });
      triggerShortcutNotice(`Supplier status set to ${STATUS_META[statusDraft].label}`);
      await refreshSelected();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to update supplier status');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedVendorId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await commercialApi.updateVendor(selectedVendorId, editForm);
      triggerShortcutNotice('Supplier details saved');
      setEditing(false);
      await refreshSelected();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to update supplier');
    } finally {
      setBusy(false);
    }
  };

  const handlePostOpeningBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedVendorId) return;
    const amount = Number(openingForm.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setErrorMsg('Opening balance must be greater than zero');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await commercialApi.addVendorOpeningBalance(selectedVendorId, {
        openingBalance: amount,
        openingBalanceDate: openingForm.date,
      });
      triggerShortcutNotice('Opening balance posted to AP');
      setOpeningForm({ amount: '', date: new Date().toISOString().slice(0, 10) });
      await refreshSelected();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to post supplier opening balance');
    } finally {
      setBusy(false);
    }
  };

  const statementParams = () => ({
    periodStart: period.start || undefined,
    periodEnd: period.end || undefined,
  });

  const handleOpenStatement = async () => {
    if (!selectedVendorId) return;
    setBusy(true);
    try {
      const stmt = await commercialApi.getVendorStatement(selectedVendorId, {
        ...statementParams(),
        saveSnapshot: true,
      });
      setStatementData(stmt);
      await loadVendorDetail(selectedVendorId);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load supplier statement');
    } finally {
      setBusy(false);
    }
  };

  const handleViewSavedStatement = async (statementId: number) => {
    if (!selectedVendorId) return;
    setBusy(true);
    try {
      const stmt = await commercialApi.getVendorStatementSnapshot(selectedVendorId, statementId);
      setStatementData(stmt);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to open archived statement');
    } finally {
      setBusy(false);
    }
  };

  const handlePrintStatement = () => {
    if (!statementData) return;
    const cur = statementData.currencyCode || currency;
    const lines = statementData.lines || [];
    const totalDebit = lines.reduce((s: number, l: any) => s + (Number(l.charge) || 0), 0);
    const totalCredit = lines.reduce((s: number, l: any) => s + (Number(l.credit) || 0), 0);
    openPrimePreview(
      'ACCOUNT_STATEMENT',
      {
        number: `STMT-VND-${statementData.vendorCode || statementData.vendorId || '0'}`,
        statementNumber: `STMT-VND-${statementData.vendorCode || statementData.vendorId || '0'}`,
        date: statementData.periodEnd,
        clientName: statementData.vendorName,
        customerName: statementData.vendorName,
        supplierName: statementData.vendorName,
        vendorCode: statementData.vendorCode || selectedVendor?.vendorCode || '',
        vendorTaxId: (selectedVendor as any)?.einOrSsn || (selectedVendor as any)?.taxId || '',
        address: statementData.remitToAddress || selectedVendor?.address || '',
        phone: selectedVendor?.phone || '',
        email: selectedVendor?.email || '',
        openingBalance: Number(statementData.openingBalance) || 0,
        closingBalance: Number(statementData.closingBalance) || 0,
        finalBalance: Number(statementData.closingBalance) || 0,
        startDate: statementData.periodStart,
        endDate: statementData.periodEnd,
        totalDebit,
        totalCredit,
        currency: cur,
        transactions: lines.map((l: any) => ({
          date: l.date,
          reference: l.number,
          description: l.type,
          debit: Number(l.charge) || 0,
          credit: Number(l.credit) || 0,
          balance: Number(l.runningBalance) || 0,
        })),
      },
      `Supplier Statement — ${statementData.vendorName}`
    );
  };

  const handleSendStatement = async () => {
    if (!selectedVendorId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const vend = selectedVendor || vendors.find(v => v.id === selectedVendorId);
      const stmt =
        statementData && Number(statementData.vendorId) === Number(selectedVendorId)
          ? statementData
          : await commercialApi.getVendorStatement(selectedVendorId, statementParams());
      const cur = stmt.currencyCode || currency;
      const lines = Array.isArray(stmt.lines) ? stmt.lines : [];
      const totalDebit = lines.reduce((s: number, l: any) => s + (Number(l.charge) || 0), 0);
      const totalCredit = lines.reduce((s: number, l: any) => s + (Number(l.credit) || 0), 0);
      setSendStatementDoc({
        documentType: 'Supplier Statement',
        documentNumber: `STMT-VND-${stmt.vendorCode || selectedVendorId}`,
        title: `${stmt.periodStart} to ${stmt.periodEnd}`,
        documentKind: 'vendor_statement',
        documentId: selectedVendorId,
        vendorId: selectedVendorId,
        periodStart: stmt.periodStart,
        periodEnd: stmt.periodEnd,
        sourceModule: 'vendors_statement',
        recipientName: vend?.companyName || stmt.vendorName || undefined,
        recipientEmail: vend?.email || undefined,
        recipientPhone: vend?.phone || undefined,
        amountLabel: formatCurrency(Number(stmt.closingBalance) || 0, cur),
        dateLabel: `${stmt.periodStart} to ${stmt.periodEnd}`,
        summaryText: `Opening AP: ${formatCurrency(Number(stmt.openingBalance) || 0, cur)}\nClosing AP: ${formatCurrency(Number(stmt.closingBalance) || 0, cur)}`,
        resolvePdfFile: async () =>
          generatePdfFileFromPrimeDoc({
            type: 'ACCOUNT_STATEMENT',
            fileName: `supplier-statement-${stmt.vendorCode || selectedVendorId}-${stmt.periodEnd}.pdf`,
            companyName: companyProfile.name,
            data: {
              type: 'ACCOUNT_STATEMENT',
              number: `STMT-VND-${stmt.vendorCode || selectedVendorId}`,
              statementNumber: `STMT-VND-${stmt.vendorCode || selectedVendorId}`,
              date: stmt.periodEnd,
              clientName: stmt.vendorName || vend?.companyName || '',
              customerName: stmt.vendorName || vend?.companyName || '',
              address: stmt.remitToAddress || vend?.address || companyProfile.address || '',
              phone: vend?.phone || companyProfile.phone || '',
              openingBalance: Number(stmt.openingBalance) || 0,
              closingBalance: Number(stmt.closingBalance) || 0,
              finalBalance: Number(stmt.closingBalance) || 0,
              startDate: stmt.periodStart,
              endDate: stmt.periodEnd,
              totalDebit,
              totalCredit,
              currency: cur,
              transactions: lines.map((l: any) => ({
                date: l.date,
                reference: l.number,
                description: l.type,
                debit: Number(l.charge) || 0,
                credit: Number(l.credit) || 0,
                balance: Number(l.runningBalance) || 0,
              })),
            } as any,
          }),
        onCustomSend: async () => {
          await loadVendorDetail(selectedVendorId);
        },
      });
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to prepare supplier statement');
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = () => {
    if (!selectedVendor) return;
    downloadSafeCsv(
      `${selectedVendor.vendorCode || 'vendor'}-bills.csv`,
      ['Bill #', 'Date', 'Due Date', 'Total', 'Balance Due', 'Status'],
      activeDetailBills.map(b => [
        b.billNumber,
        b.billDate,
        b.dueDate,
        b.total.toFixed(2),
        b.balanceDue.toFixed(2),
        b.status,
      ])
    );
    triggerShortcutNotice(`Exported ${activeDetailBills.length} bill records`);
  };

  const handleOpenAttachment = async (attachmentId: number) => {
    try {
      const raw = await documentsApi.getDocumentPreview('attachment', attachmentId);
      openDocumentPreview(mapApiPreviewToModel(raw, currency));
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load file preview');
    }
  };

  const buildVendorBillActionContext = (bill: ApiBill, pendingId?: string | null): ActionEligibilityContext<ApiBill> => ({
    authenticated,
    permissions,
    role: activeCompany?.role || null,
    companyId: activeCompany?.id ?? null,
    moduleKey: 'vendors',
    entityType: 'bill',
    record: bill,
    recordStatus: bill.status,
    pendingActionIds: pendingId ? [pendingId] : [],
  });

  const buildVendorBillActionDefinitions = (bill: ApiBill): AdvancedActionDefinition<ApiBill>[] => [
    {
      id: 'vendor.bill.open-bills',
      label: 'Go to Bills & POs',
      icon: <ArrowUpRight className="w-3.5 h-3.5 text-brand-600" />,
      group: 'process',
      groupLabel: 'Navigation',
      requiredPermission: 'bills:read',
      execute: async () => {
        openBillRecord({ billId: bill.id, billNumber: bill.billNumber, tab: 'bills' });
        setCurrentView('bills');
      },
    },
    {
      id: 'vendor.bill.statement',
      label: 'Supplier Statement',
      icon: <FileText className="w-3.5 h-3.5 text-amber-600" />,
      group: 'communication',
      groupLabel: 'Supplier',
      requiredPermission: 'vendors:read',
      execute: async () => {
        await handleOpenStatement();
      },
    },
    {
      id: 'vendor.bill.copy-number',
      label: 'Copy Bill #',
      icon: <Copy className="w-3.5 h-3.5" />,
      group: 'admin',
      groupLabel: 'Other',
      requiredPermission: 'bills:read',
      execute: async () => {
        await navigator.clipboard?.writeText(bill.billNumber);
        triggerShortcutNotice(`Copied ${bill.billNumber}`);
      },
    },
  ];

  const renderVendorBillActions = (bill: ApiBill) => {
    const defs = buildVendorBillActionDefinitions(bill);
    const ctx = buildVendorBillActionContext(bill, null);
    const resolved = resolveActions(defs, ctx);
    if (resolved.length === 0) return null;
    return (
      <AdvancedActionsMenu<ApiBill>
        label={`Actions for ${bill.billNumber}`}
        actions={resolved}
        executionContext={ctx}
        idempotencyRecordKey={bill.id}
        notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
        onExecuteAction={async action => {
          const def = action.definition;
          if (typeof def.execute === 'function') {
            await def.execute(ctx, { notify: (m, t) => triggerShortcutNotice(m, t) });
          }
        }}
      />
    );
  };

  const money = (value: number | null | undefined) => formatCurrency(Number(value || 0), vendorCurrency);

  const hoveredStats = hoveredVendor
    ? billCountsByVendor.get(hoveredVendor.id) || { total: 0, open: 0, overdue: 0 }
    : null;

  /* =========================================================================
     VIEW 1: VENDOR DIRECTORY LIST + HOVER CARD
     ========================================================================= */
  if (viewMode === 'list' || !selectedVendor) {
    return (
      <PageShell>
        <PageHeader
          title="Vendor & Supplier Center"
          subtitle="Select a supplier row to view their full AP profile, bills, aging, bank details, statements, and files."
          icon={loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Building2 className="h-4 w-4" />}
          actions={
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleExportExcel}
                disabled={exportingExcel}
              >
                {exportingExcel ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                Export Excel
              </Button>
              {canWrite && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setImportExcelOpen(true)}
                >
                  <Upload className="h-3.5 w-3.5" />
                  Import Excel
                </Button>
              )}
              {canWrite && (
                <Button variant="primary" size="sm" onClick={() => setIsNewVendorOpen(true)}>
                  <Plus className="h-3.5 w-3.5" />
                  Add Vendor
                </Button>
              )}
            </>
          }
        />

        {errorMsg && (
          <InlineAlert tone="error" onDismiss={() => setErrorMsg(null)}>
            {errorMsg}
          </InlineAlert>
        )}

        <div className="register-shell">
          <div className="register-toolbar">
            <Tabs<ListFilter>
              ariaLabel="Filter suppliers"
              value={listFilter}
              onChange={setListFilter}
              tabs={[
                { id: 'all', label: 'All Suppliers', badge: vendors.length },
                { id: 'active', label: 'Active', badge: activeCount },
                { id: 'preferred', label: 'Preferred', badge: preferredCount },
                { id: 'hold', label: 'Hold / Blocked', badge: holdCount },
              ]}
            />
            <div className="relative w-full min-[768px]:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search vendor, code, tax ID or email..."
                className="app-input pl-8"
              />
            </div>
          </div>

          {loading && vendors.length === 0 ? (
            <LoadingState label="Loading supplier directory…" />
          ) : filteredVendors.length === 0 ? (
            <EmptyState
              title="No matching suppliers"
              description={
                vendors.length === 0
                  ? 'Add your first supplier to track bills, purchase orders, AP aging, and payments.'
                  : 'Try adjusting your search or status filter.'
              }
              icon={<Building2 className="h-5 w-5" />}
              action={
                canWrite && vendors.length === 0 ? (
                  <Button variant="primary" size="sm" onClick={() => setIsNewVendorOpen(true)}>
                    <Plus className="h-3.5 w-3.5" />
                    Add Vendor
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
              {isMobileLayout ? (
                <div className="compact-txn-list p-3">
                  {pagedVendors.map(v => {
                    const meta = STATUS_META[(v.status || 'active') as VendorStatus] || STATUS_META.active;
                    const stats = billCountsByVendor.get(v.id);
                    const billTotal = stats?.total ?? 0;
                    const statusLower = (v.status || 'active').toLowerCase();
                    const categoryLabel = v.vendorCategory
                      ? `${v.vendorCategory.charAt(0).toUpperCase()}${v.vendorCategory.slice(1)}`
                      : '';
                    return (
                      <CompactEntityCard
                        key={v.id}
                        recordId={`vendor-${v.id}`}
                        muted={statusLower === 'blocked'}
                        title={v.companyName}
                        titleAccessory={
                          v.isPreferred ? (
                            <span role="img" aria-label="Preferred supplier" className="inline-flex shrink-0">
                              <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                            </span>
                          ) : undefined
                        }
                        subtitle={`${v.vendorCode}${
                          v.name && v.name !== v.companyName
                            ? ` · ${v.name}`
                            : categoryLabel
                              ? ` · ${categoryLabel}`
                              : ''
                        }`}
                        badge={
                          statusLower !== 'active' ? (
                            <CompactStatusPill
                              tone={
                                meta.tone === 'warning' ? 'open' : meta.tone === 'danger' ? 'danger' : 'neutral'
                              }
                            >
                              {meta.label}
                            </CompactStatusPill>
                          ) : undefined
                        }
                        currencyTag={v.currencyCode && v.currencyCode !== currency ? v.currencyCode : null}
                        amount={formatCurrency(v.balance, v.currencyCode || currency)}
                        amountTone={v.balance > 0 ? 'open' : 'paid'}
                        onClick={() => openVendorProfile(v.id)}
                        meta={
                          <CompactTxnMeta
                            items={[
                              `${billTotal} bill${billTotal === 1 ? '' : 's'}`,
                              stats && stats.overdue > 0 ? `${stats.overdue} overdue` : null,
                              v.terms || 'Net 30',
                            ]}
                          />
                        }
                        actions={
                          <CompactEntityContactActions phone={v.phone} email={v.email} name={v.companyName} />
                        }
                      />
                    );
                  })}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase tracking-wider font-bold text-2xs border-b border-slate-200 dark:border-slate-800 select-none">
                      <tr>
                        <th className="px-4 py-3">Code</th>
                        <th className="px-4 py-3">Supplier / Company</th>
                        <th className="px-4 py-3">Category</th>
                        <th className="px-4 py-3">Email &amp; Phone</th>
                        <th className="px-4 py-3">Terms</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 numeric-cell">Balance Due</th>
                        <th className="px-4 py-3 text-right">Profile</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                      {pagedVendors.map(v => {
                        const meta = STATUS_META[(v.status || 'active') as VendorStatus] || STATUS_META.active;
                        const stats = billCountsByVendor.get(v.id);
                        return (
                          <tr
                            key={v.id}
                            tabIndex={0}
                            onClick={() => openVendorProfile(v.id)}
                            onMouseEnter={e => handleRowHoverStart(v, e.currentTarget, e.clientX, e.clientY)}
                            onMouseMove={handleRowHoverMove}
                            onMouseLeave={handleRowHoverEnd}
                            onFocus={e => handleRowHoverStart(v, e.currentTarget)}
                            onBlur={handleRowHoverEnd}
                            onKeyDown={e => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                openVendorProfile(v.id);
                              }
                            }}
                            className="cursor-pointer transition-colors hover:bg-slate-50 dark:hover:bg-slate-850/50 focus:outline-none focus:bg-brand-50/70 dark:focus:bg-brand-500/10"
                          >
                            <td className="px-4 py-3 font-mono font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {v.vendorCode}
                            </td>
                            <td className="px-4 py-3 font-sans">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-2xs font-bold text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
                                  {initialsFor(v.companyName)}
                                </span>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white truncate">
                                    <span className="truncate">{v.companyName}</span>
                                    {v.isPreferred && (
                                      <Star className="h-3 w-3 fill-amber-400 text-amber-400 shrink-0" />
                                    )}
                                  </div>
                                  {stats && stats.total > 0 && (
                                    <div className="text-2xs text-slate-500 dark:text-slate-400">
                                      {stats.total} bill{stats.total === 1 ? '' : 's'}
                                      {stats.overdue > 0 ? ` · ${stats.overdue} overdue` : ''}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="px-4 py-3 font-sans capitalize text-xs text-slate-600 dark:text-slate-300">
                              {v.vendorCategory || 'Goods'}
                            </td>
                            <td className="px-4 py-3 font-sans">
                              <div className="text-xs text-slate-700 dark:text-slate-300 truncate max-w-[210px]">
                                {v.email || '—'}
                              </div>
                              {v.phone && (
                                <div className="text-2xs font-mono text-slate-500 dark:text-slate-400">{v.phone}</div>
                              )}
                            </td>
                            <td className="px-4 py-3 font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {v.terms || 'Net 30'}
                            </td>
                            <td className="px-4 py-3 font-sans">
                              <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                            </td>
                            <td
                              className={`px-4 py-3 numeric-cell font-mono font-bold tabular-nums ${
                                v.balance > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {formatCurrency(v.balance, v.currencyCode || currency)}
                            </td>
                            <td className="px-4 py-3 text-right font-sans">
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 dark:text-brand-300">
                                Open <ChevronRight className="h-3.5 w-3.5" />
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {totalListPages > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 py-2.5 text-xs text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
                  <span>
                    Page <strong className="text-slate-900 dark:text-white">{listPage}</strong> of {totalListPages} ·{' '}
                    {filteredVendors.length} suppliers
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={listPage <= 1}
                      onClick={() => setListPage(p => Math.max(1, p - 1))}
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      Previous
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={listPage >= totalListPages}
                      onClick={() => setListPage(p => Math.min(totalListPages, p + 1))}
                    >
                      Next
                      <ChevronRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Hover Quick-Detail Card (portaled to body so position: fixed always anchors to viewport cursor) */}
        {hoveredVendor && typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={hoverCardRef}
              role="tooltip"
              style={{ position: 'fixed', top: hoverPos.top, left: hoverPos.left }}
              className="pointer-events-none fixed z-50 w-[348px] max-w-[calc(100vw-20px)] rounded-xl border border-slate-200 bg-white/95 p-4 space-y-3 shadow-xl backdrop-blur-md dark:border-white/15 dark:bg-slate-900/95"
            >
              <div className="flex items-start justify-between gap-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-xs font-bold text-slate-950">
                    {initialsFor(hoveredVendor.companyName)}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-bold text-sm text-slate-900 dark:text-white truncate">
                      <span className="truncate">{hoveredVendor.companyName}</span>
                      {hoveredVendor.isPreferred && <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400 shrink-0" />}
                    </div>
                    <div className="text-2xs font-mono text-slate-500 dark:text-slate-400">
                      {hoveredVendor.vendorCode} · {hoveredVendor.name}
                    </div>
                  </div>
                </div>
                <StatusBadge tone={(STATUS_META[hoveredVendor.status] || STATUS_META.active).tone}>
                  {(STATUS_META[hoveredVendor.status] || STATUS_META.active).label}
                </StatusBadge>
              </div>

              <div className="grid grid-cols-2 gap-x-3 gap-y-2 border-y border-slate-100 py-2.5 text-2xs dark:border-white/[0.08]">
                <div>
                  <div className="text-slate-400 font-semibold">Email</div>
                  <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                    {hoveredVendor.email || 'None on file'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400 font-semibold">Phone</div>
                  <div className="font-mono font-medium text-slate-800 dark:text-slate-200 truncate">
                    {hoveredVendor.phone || 'None on file'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400 font-semibold">Tax ID / TPIN</div>
                  <div className="font-mono font-medium text-slate-800 dark:text-slate-200 truncate">
                    {hoveredVendor.taxId || 'None on file'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400 font-semibold">Category &amp; Terms</div>
                  <div className="font-medium capitalize text-slate-800 dark:text-slate-200">
                    {hoveredVendor.vendorCategory} · {hoveredVendor.terms}
                  </div>
                </div>
                {hoveredVendor.bankAccountNumber && (
                  <div className="col-span-2">
                    <div className="text-slate-400 font-semibold">Bank Account</div>
                    <div className="font-mono text-slate-700 dark:text-slate-300 truncate">
                      {hoveredVendor.bankName || 'Bank'} · {hoveredVendor.bankAccountNumber}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between text-2xs">
                <div className="text-slate-500 dark:text-slate-400">
                  <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                    {hoveredStats?.total ?? 0}
                  </span>{' '}
                  bills ({hoveredStats?.open ?? 0} open)
                </div>
                <div className="font-mono font-bold text-rose-600 dark:text-rose-400 tabular-nums">
                  Bal: {formatCurrency(hoveredVendor.balance, hoveredVendor.currencyCode || currency)}
                </div>
              </div>
            </div>,
            document.body
          )}
        <ExcelImportModal
          open={importExcelOpen}
          onClose={() => setImportExcelOpen(false)}
          entity="vendors"
          onImported={loadData}
        />
      </PageShell>
    );
  }

  /* =========================================================================
     VIEW 2: SELECTED VENDOR FULL PAGE (SAME LAYOUT AS CUSTOMER CENTER)
     ========================================================================= */
  return (
    <PageShell>
      {/* Top Bar with Back, Breadcrumb & Page Actions */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-3.5 dark:border-white/[0.08]">
        <div className="flex min-w-0 items-center gap-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setEditing(false);
              setViewMode('list');
            }}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Vendor List
          </Button>
          <div className="min-w-0">
            <h1 className="page-title truncate flex items-center gap-2">
              <span>{selectedVendor.companyName}</span>
              {profile?.isPreferred && <Star className="h-4 w-4 fill-amber-400 text-amber-400 shrink-0" />}
            </h1>
            <nav aria-label="Breadcrumb" className="mt-0.5 flex items-center gap-1.5 text-2xs text-slate-500 dark:text-slate-400">
              <span>Purchasing</span>
              <span aria-hidden="true">›</span>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className="hover:text-brand-600 dark:hover:text-brand-300 transition-colors"
              >
                Vendors
              </button>
              <span aria-hidden="true">›</span>
              <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                {selectedVendor.companyName}
              </span>
            </nav>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={handleOpenStatement} disabled={busy}>
            <FileText className="h-3.5 w-3.5 text-brand-600 dark:text-brand-400" />
            Supplier Statement
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setCurrentView('bills')}>
            <ArrowUpRight className="h-3.5 w-3.5" />
            Bills &amp; POs
          </Button>
          {canWrite && (
            <Button variant="primary" size="sm" onClick={() => setIsNewVendorOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              Add Vendor
            </Button>
          )}
        </div>
      </div>

      {errorMsg && (
        <InlineAlert tone="error" onDismiss={() => setErrorMsg(null)}>
          {errorMsg}
        </InlineAlert>
      )}

      <div className="grid grid-cols-1 min-[900px]:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN: Vendor Information + Remit Address & Bank + Files */}
        <aside className="min-[900px]:col-span-4 space-y-4">
          <div className="surface overflow-visible">
            <div className="surface-header">
              <div className="flex items-center gap-2">
                {profileLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin text-brand-600" />
                ) : (
                  <Building2 className="h-4 w-4 text-brand-600 dark:text-brand-400" />
                )}
                <h2 className="section-title">Vendor Information</h2>
              </div>
              {canWrite && (
                <button
                  type="button"
                  onClick={() => setEditing(v => !v)}
                  aria-label="Edit vendor details"
                  title="Edit supplier details"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="p-4 space-y-4">
              {/* Actions Dropdown */}
              <div ref={actionsMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setActionsMenuOpen(v => !v)}
                  aria-expanded={actionsMenuOpen}
                  className="app-input flex w-full items-center justify-between text-xs font-semibold text-slate-700 hover:border-slate-300 dark:text-slate-200"
                >
                  <span>Actions</span>
                  <ChevronDown
                    className={`h-4 w-4 text-slate-400 transition-transform ${actionsMenuOpen ? 'rotate-180' : ''}`}
                  />
                </button>

                {actionsMenuOpen && (
                  <div className="absolute left-0 right-0 z-30 mt-1.5 rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg dark:border-white/10 dark:bg-slate-900 text-xs">
                    {canWrite && (
                      <button
                        type="button"
                        onClick={() => {
                          setActionsMenuOpen(false);
                          setEditing(true);
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                      >
                        <Pencil className="h-3.5 w-3.5 text-slate-400" />
                        Edit Supplier Details
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setActionsMenuOpen(false);
                        setCurrentView('bills');
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                    >
                      <ArrowUpRight className="h-3.5 w-3.5 text-brand-600" />
                      Open Bills &amp; Purchase Orders
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setActionsMenuOpen(false);
                        void handleOpenStatement();
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                    >
                      <FileText className="h-3.5 w-3.5 text-slate-400" />
                      Generate Supplier Statement
                    </button>
                    {canSendStatements && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setActionsMenuOpen(false);
                          void handleSendStatement();
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                      >
                        <Send className="h-3.5 w-3.5 text-brand-600" />
                        Email Supplier Statement
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Identity Header */}
              <div className="flex items-start justify-between gap-2.5 pt-1">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-sm font-bold text-slate-950">
                    {initialsFor(selectedVendor.companyName)}
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-slate-900 dark:text-white truncate">
                      {selectedVendor.companyName}
                    </div>
                    <div className="text-2xs text-slate-500 dark:text-slate-400 truncate">
                      {profile?.vendorCode || selectedVendor.vendorCode} ·{' '}
                      <span className="capitalize">{profile?.vendorCategory || selectedVendor.vendorCategory}</span>
                    </div>
                  </div>
                </div>
                <StatusBadge tone={STATUS_META[status].tone}>{STATUS_META[status].label}</StatusBadge>
              </div>

              {status !== 'active' && (
                <InlineAlert tone={status === 'on_hold' ? 'warning' : 'error'}>
                  <span className="text-2xs">
                    {STATUS_META[status].help} Payments are blocked while this status is in effect.
                  </span>
                </InlineAlert>
              )}

              {/* Inline Edit Drawer */}
              {editing && (
                <form
                  onSubmit={handleSaveDetails}
                  className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-white/[0.03]"
                >
                  <FormField label="Email">
                    <input
                      type="email"
                      className="app-input"
                      value={editForm.email}
                      onChange={e => setEditForm(p => ({ ...p, email: e.target.value }))}
                    />
                  </FormField>
                  <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
                    <FormField label="Phone">
                      <input
                        className="app-input font-mono"
                        value={editForm.phone}
                        onChange={e => setEditForm(p => ({ ...p, phone: e.target.value }))}
                      />
                    </FormField>
                    <FormField label="Tax ID / TPIN">
                      <input
                        className="app-input font-mono"
                        value={editForm.taxId}
                        onChange={e => setEditForm(p => ({ ...p, taxId: e.target.value }))}
                      />
                    </FormField>
                  </div>
                  <FormField label="Supplier Category">
                    <select
                      value={editForm.vendorCategory}
                      onChange={e => setEditForm(p => ({ ...p, vendorCategory: e.target.value }))}
                      className="app-input"
                    >
                      <option value="goods">Goods</option>
                      <option value="services">Services</option>
                      <option value="logistics">Logistics</option>
                      <option value="utilities">Utilities</option>
                      <option value="contractor">Contractor</option>
                      <option value="other">Other</option>
                    </select>
                  </FormField>
                  <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
                    <FormField label="Bank Name">
                      <input
                        className="app-input"
                        value={editForm.bankName}
                        onChange={e => setEditForm(p => ({ ...p, bankName: e.target.value }))}
                      />
                    </FormField>
                    <FormField label="Bank Branch">
                      <input
                        className="app-input"
                        value={editForm.bankBranch}
                        onChange={e => setEditForm(p => ({ ...p, bankBranch: e.target.value }))}
                      />
                    </FormField>
                  </div>
                  <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
                    <FormField label="Account Name">
                      <input
                        className="app-input"
                        value={editForm.bankAccountName}
                        onChange={e => setEditForm(p => ({ ...p, bankAccountName: e.target.value }))}
                      />
                    </FormField>
                    <FormField label="Account Number">
                      <input
                        className="app-input font-mono"
                        value={editForm.bankAccountNumber}
                        onChange={e => setEditForm(p => ({ ...p, bankAccountNumber: e.target.value }))}
                      />
                    </FormField>
                  </div>
                  <FormField label="Remit Address">
                    <textarea
                      rows={2}
                      className="app-input"
                      value={editForm.address}
                      onChange={e => setEditForm(p => ({ ...p, address: e.target.value }))}
                    />
                  </FormField>
                  <FormField label="Notes">
                    <textarea
                      rows={2}
                      className="app-input"
                      value={editForm.notes}
                      onChange={e => setEditForm(p => ({ ...p, notes: e.target.value }))}
                    />
                  </FormField>
                  <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={editForm.isPreferred}
                      onChange={e => setEditForm(p => ({ ...p, isPreferred: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300 text-brand-600"
                    />
                    Preferred supplier
                  </label>
                  <div className="flex justify-end gap-2 pt-1">
                    <Button variant="secondary" size="sm" onClick={() => setEditing(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" variant="primary" size="sm" loading={busy}>
                      <Save className="h-3.5 w-3.5" />
                      Save
                    </Button>
                  </div>
                </form>
              )}

              {/* Key-Value Grid */}
              <div className="grid grid-cols-2 gap-x-3 gap-y-3 border-t border-slate-200 pt-3.5 text-xs dark:border-white/[0.08]">
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <User className="h-3 w-3 shrink-0" /> Contact
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {selectedVendor.name || '—'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <Mail className="h-3 w-3 shrink-0" /> Email
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-200 truncate" title={selectedVendor.email}>
                    {selectedVendor.email || 'None on file'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <Shield className="h-3 w-3 shrink-0" /> Tax ID / TPIN
                  </div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {selectedVendor.taxId || 'None on file'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <Clock className="h-3 w-3 shrink-0" /> Payment Terms
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-200">
                    {profile?.terms || selectedVendor.terms || 'Net 30'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <Hash className="h-3 w-3 shrink-0" /> 1099 Reporting
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-200">
                    {profile?.is1099Eligible ? 'Eligible' : 'Not eligible'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <Phone className="h-3 w-3 shrink-0" /> Phone Number
                  </div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {selectedVendor.phone || 'None on file'}
                  </div>
                </div>
              </div>

              {/* Supplier Status Control */}
              {canWrite && (
                <div className="space-y-2 border-t border-slate-200 pt-3.5 dark:border-white/[0.08]">
                  <label className="app-label">Supplier Status Control</label>
                  <div className="flex items-center gap-2">
                    <select
                      value={statusDraft}
                      onChange={e => setStatusDraft(e.target.value as VendorStatus)}
                      className="app-input flex-1"
                    >
                      <option value="active">Active</option>
                      <option value="on_hold">Payment hold</option>
                      <option value="inactive">Inactive</option>
                      <option value="blocked">Blocked</option>
                    </select>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={handleSaveStatus}
                      disabled={busy || statusDraft === status}
                    >
                      <Save className="h-3.5 w-3.5" />
                      Save
                    </Button>
                  </div>
                  <p className="text-2xs text-slate-400">{STATUS_META[statusDraft].help}</p>
                </div>
              )}

              {/* Address & Bank Details Cards */}
              <div className="space-y-2.5 border-t border-slate-200 pt-3.5 dark:border-white/[0.08]">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                    <MapPin className="h-3.5 w-3.5 text-brand-600 dark:text-brand-400" />
                    Remit Address &amp; Banking
                  </span>
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => setEditing(true)}
                      title="Edit address & bank details"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:text-slate-400 dark:hover:bg-white/10"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                  )}
                </div>

                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white text-slate-500 border border-slate-200 dark:bg-slate-800 dark:border-white/10 dark:text-slate-300">
                      <MapPin className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0 text-xs">
                      <div className="font-semibold text-slate-900 dark:text-white">Remit-To Address</div>
                      <p className="mt-0.5 text-2xs leading-relaxed text-slate-600 dark:text-slate-400">
                        {profile?.address || selectedVendor.address || 'No address on file'}
                      </p>
                      {selectedVendor.phone && (
                        <div className="mt-1 font-mono text-2xs text-slate-500 dark:text-slate-400">
                          {selectedVendor.phone}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-brand-300 bg-brand-50/50 p-3 dark:border-brand-500/35 dark:bg-brand-500/10">
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white text-brand-700 border border-brand-200 dark:bg-slate-800 dark:border-brand-500/30 dark:text-brand-300">
                      <Landmark className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0 text-xs">
                      <div className="font-semibold text-slate-900 dark:text-white">Bank Settlement Details</div>
                      <p className="mt-0.5 text-2xs leading-relaxed text-slate-600 dark:text-slate-300 font-mono">
                        {profile?.bankAccountNumber
                          ? `${profile.bankName || 'Bank'} · ${profile.bankAccountName || '—'} · ${profile.bankAccountNumber}${
                              profile.bankBranch ? ` (${profile.bankBranch})` : ''
                            }`
                          : 'No bank details on file'}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Files Section */}
              <div className="space-y-2.5 border-t border-slate-200 pt-3.5 dark:border-white/[0.08]">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                    <FolderOpen className="h-3.5 w-3.5 text-brand-600 dark:text-brand-400" />
                    Files
                  </span>
                  {canUpload && (
                    <button
                      type="button"
                      onClick={() => setUploadOpen(true)}
                      title="Attach file to supplier"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:text-slate-400 dark:hover:bg-white/10"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                {vendorAttachments.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-200 p-3 text-center text-2xs text-slate-500 dark:border-white/10 dark:text-slate-400">
                    No files attached to this supplier yet.
                    {canUpload && (
                      <button
                        type="button"
                        onClick={() => setUploadOpen(true)}
                        className="ml-1.5 font-semibold text-brand-600 hover:underline dark:text-brand-300"
                      >
                        Upload file
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {vendorAttachments.map(att => (
                      <div
                        key={att.attachmentId}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-2.5 py-2 text-xs dark:border-white/[0.08]"
                      >
                        <button
                          type="button"
                          onClick={() => void handleOpenAttachment(att.attachmentId)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300">
                            <FileText className="h-3.5 w-3.5" />
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate font-semibold text-slate-800 dark:text-slate-200">
                              {att.originalName}
                            </span>
                            <span className="block text-2xs text-slate-400 font-mono">
                              {formatFileSize(att.sizeBytes)}
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void documentsApi.downloadAttachment(att.attachmentId, att.originalName)}
                          title="Download file"
                          aria-label={`Download ${att.originalName}`}
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </aside>

        {/* RIGHT COLUMN: Bills Summary Card + AP Ledger Tabs */}
        <div className="min-[900px]:col-span-8 space-y-4">
          {/* Top Summary Card with Segmented Bar */}
          <div className="surface p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="section-title">Bills &amp; AP Exposure</h2>
                {activeFinancialYear && (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-white/[0.1] bg-slate-50 dark:bg-white/[0.04] px-2 py-0.5 text-2xs text-slate-600 dark:text-slate-300">
                    <span className="font-mono font-semibold">{activeFinancialYear.code}</span>
                    <button
                      type="button"
                      onClick={() => setActiveFinancialYearId?.('all')}
                      className="text-brand-600 dark:text-brand-400 hover:underline font-medium"
                    >
                      All years
                    </button>
                  </span>
                )}
              </div>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                YTD Spend:{' '}
                <strong className="font-mono text-slate-900 dark:text-white tabular-nums">
                  {profile ? money(profile.ytdSpend) : '—'}
                </strong>
              </span>
            </div>

            <div className="flex flex-wrap items-baseline justify-between gap-3 text-xs">
              <div className="text-slate-600 dark:text-slate-300">
                Total billed value:{' '}
                <strong className="font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                  {money(billBreakdown.totalValue)}
                </strong>
                <span className="ml-2 text-2xs text-slate-500">
                  {vendorBills.length} Bill{vendorBills.length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="text-slate-600 dark:text-slate-300">
                Net AP exposure:{' '}
                <strong className="font-mono text-sm font-bold text-rose-600 dark:text-rose-400 tabular-nums">
                  {profile ? money(profile.exposure.netExposure) : money(selectedVendor.balance)}
                </strong>
              </div>
            </div>

            <div
              className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.06] gap-0.5"
              role="img"
              aria-label={`Paid ${billBreakdown.paidPct.toFixed(0)}%, Due ${billBreakdown.duePct.toFixed(0)}%, Overdue ${billBreakdown.overduePct.toFixed(0)}%`}
            >
              {billBreakdown.paidValue > 0 && (
                <div
                  className="h-full bg-emerald-500 rounded-l-full transition-all"
                  style={{ width: `${Math.max(3, billBreakdown.paidPct)}%` }}
                />
              )}
              {billBreakdown.dueValue > 0 && (
                <div
                  className="h-full bg-amber-400 transition-all"
                  style={{ width: `${Math.max(3, billBreakdown.duePct)}%` }}
                />
              )}
              {billBreakdown.overdueValue > 0 && (
                <div
                  className="h-full bg-rose-500 rounded-r-full transition-all"
                  style={{ width: `${Math.max(3, billBreakdown.overduePct)}%` }}
                />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
                <span className="font-semibold text-slate-800 dark:text-slate-200">Paid</span>
                <span className="text-2xs text-slate-500">{billBreakdown.paidCount} Bills</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                  {money(billBreakdown.paidValue)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-amber-400 shrink-0" aria-hidden="true" />
                <span className="font-semibold text-slate-800 dark:text-slate-200">Due</span>
                <span className="text-2xs text-slate-500">{billBreakdown.dueCount} Bills</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                  {money(billBreakdown.dueValue)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-rose-500 shrink-0" aria-hidden="true" />
                <span className="font-semibold text-slate-800 dark:text-slate-200">Overdue</span>
                <span className="text-2xs text-slate-500">{billBreakdown.overdueCount} Bills</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                  {money(billBreakdown.overdueValue)}
                </span>
              </div>
            </div>

            {profile && (
              <div className="grid grid-cols-2 min-[600px]:grid-cols-4 gap-3 border-t border-slate-200 pt-3.5 text-xs dark:border-white/[0.08]">
                <div>
                  <div className="text-2xs font-semibold text-slate-400">Open Bill Balance</div>
                  <div className="mt-0.5 font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                    {money(profile.exposure.openBillBalance)}
                  </div>
                </div>
                <div>
                  <div className="text-2xs font-semibold text-slate-400">Unapplied Credits</div>
                  <div className="mt-0.5 font-mono font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {money(profile.exposure.unappliedVendorCredits)}
                  </div>
                </div>
                <div>
                  <div className="text-2xs font-semibold text-slate-400">Open Purchase Orders</div>
                  <div className="mt-0.5 font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                    {profile.counts.openPurchaseOrders}
                  </div>
                </div>
                <div>
                  <div className="text-2xs font-semibold text-slate-400">Currency &amp; Terms</div>
                  <div className="mt-0.5 font-mono font-bold text-slate-900 dark:text-white">
                    {vendorCurrency} · {profile.terms || selectedVendor.terms}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Main Ledger Card */}
          <div className="surface overflow-hidden">
            <div className="p-4 pb-3 border-b border-slate-200 dark:border-white/[0.08] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FileText className="h-4 w-4 text-brand-600 dark:text-brand-400" />
                  <h2 className="section-title">Bills &amp; Payables Activity</h2>
                </div>
                <Button variant="secondary" size="sm" onClick={handleExportCsv}>
                  <Download className="h-3.5 w-3.5" />
                  Export CSV
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-2xs text-slate-500 dark:text-slate-400">
                <span>
                  Payment Term:{' '}
                  <strong className="text-slate-800 dark:text-slate-200">
                    {profile?.terms || selectedVendor.terms}
                  </strong>
                </span>
                <span>
                  Account Payable:{' '}
                  <strong className="text-slate-800 dark:text-slate-200">
                    {profile?.vendorCode || selectedVendor.vendorCode} - {selectedVendor.companyName}
                  </strong>
                </span>
                <span>
                  Last Activity:{' '}
                  <strong className="text-slate-800 dark:text-slate-200">
                    {profile?.lastPaymentDate
                      ? `Payment ${profile.lastPaymentDate}`
                      : profile?.lastBillDate
                        ? `Bill ${profile.lastBillDate}`
                        : 'No AP activity'}
                  </strong>
                </span>
              </div>

              <Tabs<DetailTab>
                ariaLabel="Supplier detail sections"
                value={detailTab}
                onChange={setDetailTab}
                tabs={[
                  { id: 'bills', label: 'Bills', badge: vendorBills.length },
                  { id: 'open', label: 'Open Bills', badge: openBills.length },
                  { id: 'aging', label: 'AP Aging' },
                  { id: 'statements', label: 'Statements', badge: statements.length },
                ]}
              />
            </div>

            {(detailTab === 'bills' || detailTab === 'open') && (
              <>
                {!profile?.openingBalanceBillId && canWrite && detailTab === 'bills' && (
                  <form
                    onSubmit={handlePostOpeningBalance}
                    className="m-4 rounded-lg border border-dashed border-slate-300 bg-slate-50/70 p-3.5 space-y-2.5 dark:border-white/15 dark:bg-white/[0.02]"
                  >
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-200">
                      <Building2 className="h-4 w-4 text-amber-600" />
                      Bring forward an opening balance
                    </div>
                    <p className="text-2xs text-slate-500">
                      Posts an opening supplier bill and Dr Opening Balance Equity / Cr Accounts Payable, keeping the AP
                      subledger and GL reconciled.
                    </p>
                    <div className="flex flex-wrap items-end gap-2.5">
                      <div className="w-full min-[600px]:w-auto">
                        <label className="app-label">Opening Balance</label>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={openingForm.amount}
                          onChange={e => setOpeningForm(p => ({ ...p, amount: e.target.value }))}
                          className="app-input w-full min-[600px]:w-36 font-mono"
                        />
                      </div>
                      <div className="w-full min-[600px]:w-auto">
                        <label className="app-label">Opening Date</label>
                        <input
                          type="date"
                          value={openingForm.date}
                          onChange={e => setOpeningForm(p => ({ ...p, date: e.target.value }))}
                          className="app-input w-full min-[600px]:w-40"
                        />
                      </div>
                      <Button type="submit" variant="primary" size="sm" disabled={busy}>
                        Post Opening Balance
                      </Button>
                    </div>
                  </form>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-100 dark:border-white/[0.06] bg-slate-50/60 dark:bg-white/[0.01]">
                  <div className="relative w-full min-[600px]:w-64">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={billSearch}
                      onChange={e => setBillSearch(e.target.value)}
                      placeholder="Search bill # or memo..."
                      className="app-input pl-8"
                    />
                  </div>
                  <div className="flex w-full min-[600px]:w-auto items-center gap-2">
                    <label className="shrink-0 text-2xs font-semibold text-slate-500">Sort by</label>
                    <select
                      value={billSort}
                      onChange={e => setBillSort(e.target.value as any)}
                      className="app-input flex-1 min-[600px]:w-44"
                    >
                      <option value="date_desc">Date (Newest)</option>
                      <option value="date_asc">Date (Oldest)</option>
                      <option value="total_desc">Total (High–Low)</option>
                      <option value="balance_desc">Balance Due</option>
                    </select>
                  </div>
                </div>

                {isMobileLayout ? (
                  pagedDetailBills.length === 0 ? (
                    <div className="px-4 py-10 text-center text-xs text-slate-500">
                      {detailTab === 'open'
                        ? 'No open bills outstanding for this supplier.'
                        : 'No bills recorded for this supplier.'}
                    </div>
                  ) : (
                    <div className="compact-txn-list p-3">
                      {pagedDetailBills.map(b => {
                        const pStatus = billPaymentTone(b, todayStr);
                        return (
                          <CompactTransactionCard
                            key={b.id}
                            recordId={`vendor-bill-${b.id}`}
                            muted={b.status === 'voided'}
                            onClick={() => {
                              openBillRecord({ billId: b.id, billNumber: b.billNumber, tab: 'bills' });
                              setCurrentView('bills');
                            }}
                            primaryId={b.billNumber}
                            subtitle={b.vendorName || selectedVendor?.companyName || ''}
                            badge={
                              <CompactStatusPill
                                tone={
                                  pStatus.tone === 'success'
                                    ? 'paid'
                                    : pStatus.tone === 'danger'
                                      ? 'danger'
                                      : pStatus.label === 'Partial'
                                        ? 'partial'
                                        : pStatus.tone === 'warning'
                                          ? 'open'
                                          : 'neutral'
                                }
                              >
                                {pStatus.label}
                              </CompactStatusPill>
                            }
                            currencyTag={b.currencyCode && b.currencyCode !== currency ? b.currencyCode : null}
                            amount={formatCurrency(b.balanceDue, vendorCurrency)}
                            amountTone={b.balanceDue > 0 ? 'open' : 'paid'}
                            meta={
                              <CompactTxnMeta
                                items={[
                                  formatCompactTxnDate(b.billDate),
                                  `Total ${formatCurrency(b.total, vendorCurrency)}`,
                                  `Paid ${formatCurrency(b.amountPaid, vendorCurrency)}`,
                                  `Due ${formatCompactTxnDate(b.dueDate)}`,
                                ]}
                              />
                            }
                            actions={renderVendorBillActions(b)}
                          />
                        );
                      })}
                    </div>
                  )
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase tracking-wider font-bold text-2xs border-b border-slate-200 dark:border-slate-800 select-none">
                        <tr>
                          <th className="px-4 py-3">Bill #</th>
                          <th className="px-4 py-3 numeric-cell">Total</th>
                          <th className="px-4 py-3 numeric-cell">Paid</th>
                          <th className="px-4 py-3 numeric-cell">Balance Due</th>
                          <th className="px-4 py-3">Date</th>
                          <th className="px-4 py-3">Due Date</th>
                          <th className="px-4 py-3 text-center">Payment Status</th>
                          <th className="px-4 py-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                        {pagedDetailBills.length === 0 ? (
                          <tr>
                            <td colSpan={8} className="px-4 py-10 text-center text-slate-500 font-sans">
                              {detailTab === 'open'
                                ? 'No open bills outstanding for this supplier.'
                                : 'No bills recorded for this supplier.'}
                            </td>
                          </tr>
                        ) : (
                          pagedDetailBills.map(b => {
                            const pStatus = billPaymentTone(b, todayStr);
                            return (
                              <tr key={b.id} className="transition-colors hover:bg-slate-50 dark:hover:bg-slate-850/50">
                                <td className="px-4 py-3 whitespace-nowrap">
                                  <RecordNumberLink
                                    number={b.billNumber}
                                    showIcon
                                    title={`Open & highlight ${b.billNumber} in Bills`}
                                    onClick={() => {
                                      openBillRecord({ billId: b.id, billNumber: b.billNumber, tab: 'bills' });
                                      setCurrentView('bills');
                                    }}
                                  />
                                </td>
                                <td className="px-4 py-3 numeric-cell font-mono font-bold tabular-nums">
                                  {formatCurrency(b.total, vendorCurrency)}
                                </td>
                                <td className="px-4 py-3 numeric-cell font-mono text-emerald-600 dark:text-emerald-400 tabular-nums">
                                  {formatCurrency(b.amountPaid, vendorCurrency)}
                                </td>
                                <td className="px-4 py-3 numeric-cell font-mono font-bold text-rose-600 dark:text-rose-400 tabular-nums">
                                  {formatCurrency(b.balanceDue, vendorCurrency)}
                                </td>
                                <td className="px-4 py-3 font-mono text-xs text-slate-500 whitespace-nowrap">{b.billDate}</td>
                                <td className="px-4 py-3 font-mono text-xs text-slate-500 whitespace-nowrap">{b.dueDate}</td>
                                <td className="px-4 py-3 text-center font-sans">
                                  <StatusBadge tone={pStatus.tone}>{pStatus.label}</StatusBadge>
                                </td>
                                <td className="px-4 py-3 text-right font-sans">{renderVendorBillActions(b)}</td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                )}

                {activeDetailBills.length > BILL_PAGE_SIZE && (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 py-2.5 text-xs text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
                    <span>
                      Page <strong className="text-slate-900 dark:text-white">{billPage}</strong> of {totalBillPages}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={billPage <= 1}
                        onClick={() => setBillPage(p => Math.max(1, p - 1))}
                      >
                        Previous
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={billPage >= totalBillPages}
                        onClick={() => setBillPage(p => Math.min(totalBillPages, p + 1))}
                      >
                        Next
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}

            {detailTab === 'aging' && (
              <div className="p-4 space-y-4">
                <div className="grid grid-cols-2 min-[600px]:grid-cols-5 gap-2">
                  <AgingCell label="Current" value={profile ? money(profile.aging.current) : '—'} />
                  <AgingCell label="1–30" value={profile ? money(profile.aging.days1To30) : '—'} />
                  <AgingCell label="31–60" value={profile ? money(profile.aging.days31To60) : '—'} />
                  <AgingCell label="61–90" value={profile ? money(profile.aging.days61To90) : '—'} />
                  <AgingCell label="90+" value={profile ? money(profile.aging.daysOver90) : '—'} danger />
                </div>
                <div className="flex flex-wrap gap-4 text-2xs text-slate-500">
                  <span>
                    Open bill balance:{' '}
                    <span className="font-mono font-semibold">{profile ? money(profile.aging.total) : '—'}</span>
                  </span>
                  <span>
                    Unapplied credit:{' '}
                    <span className="font-mono font-semibold">
                      {profile ? money(profile.aging.unappliedCredit) : '—'}
                    </span>
                  </span>
                  <span>
                    Unapplied prepayment:{' '}
                    <span className="font-mono font-semibold">
                      {profile ? money(profile.aging.unappliedPayment) : '—'}
                    </span>
                  </span>
                  <span>As of {profile?.asOfDate || '—'}</span>
                </div>
                <div className="surface overflow-hidden">
                  {isMobileLayout ? (
                    (profile?.aging.bills || []).length === 0 ? (
                      <div className="px-4 py-10 text-center text-xs text-slate-500">
                        No aged AP for this supplier.
                      </div>
                    ) : (
                      <div className="compact-txn-list p-3">
                        {profile!.aging.bills.map(b => (
                          <CompactTransactionCard
                            key={b.billId}
                            recordId={`vendor-aging-${b.billId}`}
                            onClick={() => {
                              openBillRecord({ billId: b.billId, billNumber: b.billNumber, tab: 'bills' });
                              setCurrentView('bills');
                            }}
                            primaryId={b.billNumber}
                            subtitle={selectedVendor?.companyName || ''}
                            badge={
                              b.daysPastDue > 0 ? (
                                <CompactStatusPill tone="danger">{b.daysPastDue}d past due</CompactStatusPill>
                              ) : (
                                <CompactStatusPill tone="neutral">Current</CompactStatusPill>
                              )
                            }
                            amount={money(b.balanceDue)}
                            amountTone={b.balanceDue > 0 ? 'open' : 'paid'}
                            meta={
                              <CompactTxnMeta
                                items={[
                                  formatCompactTxnDate(b.billDate),
                                  `Due ${formatCompactTxnDate(b.dueDate)}`,
                                  `${b.daysPastDue}d past due`,
                                  `Original ${money(b.originalBalance)}`,
                                  b.appliedUnapplied > 0
                                    ? `Credits / Pmts -${money(b.appliedUnapplied)}`
                                    : null,
                                ]}
                              />
                            }
                          />
                        ))}
                      </div>
                    )
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase tracking-wider font-bold text-2xs border-b border-slate-200 dark:border-slate-800 select-none">
                          <tr>
                            <th className="px-4 py-3">Bill #</th>
                            <th className="px-4 py-3">Bill Date</th>
                            <th className="px-4 py-3">Due Date</th>
                            <th className="px-4 py-3 numeric-cell">Days Past Due</th>
                            <th className="px-4 py-3 numeric-cell">Original</th>
                            <th className="px-4 py-3 numeric-cell">Credits/Pmts</th>
                            <th className="px-4 py-3 numeric-cell">Open</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                          {(profile?.aging.bills || []).length === 0 ? (
                            <tr>
                              <td colSpan={7} className="px-4 py-10 text-center text-slate-500 font-sans">
                                No aged AP for this supplier.
                              </td>
                            </tr>
                          ) : (
                            profile!.aging.bills.map(b => (
                              <tr key={b.billId} className="transition-colors hover:bg-slate-50 dark:hover:bg-slate-850/50">
                                <td className="px-4 py-3 whitespace-nowrap">
                                  <RecordNumberLink
                                    number={b.billNumber}
                                    showIcon
                                    title={`Open & highlight ${b.billNumber} in Bills`}
                                    onClick={() => {
                                      openBillRecord({ billId: b.billId, billNumber: b.billNumber, tab: 'bills' });
                                      setCurrentView('bills');
                                    }}
                                  />
                                </td>
                                <td className="px-4 py-3 text-slate-500 whitespace-nowrap">{b.billDate}</td>
                                <td className="px-4 py-3 text-slate-500 whitespace-nowrap">{b.dueDate}</td>
                                <td className="px-4 py-3 numeric-cell tabular-nums">{b.daysPastDue}</td>
                                <td className="px-4 py-3 numeric-cell tabular-nums">{money(b.originalBalance)}</td>
                                <td className="px-4 py-3 numeric-cell tabular-nums text-emerald-600 dark:text-emerald-400">
                                  {b.appliedUnapplied > 0 ? `-${money(b.appliedUnapplied)}` : '—'}
                                </td>
                                <td className="px-4 py-3 numeric-cell tabular-nums font-bold text-rose-600 dark:text-rose-400">{money(b.balanceDue)}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {detailTab === 'statements' && (
              <div className="p-4 space-y-4">
                <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <div className="w-full min-[600px]:w-auto">
                    <label className="app-label">Period start</label>
                    <input
                      type="date"
                      value={period.start}
                      onChange={e => setPeriod(p => ({ ...p, start: e.target.value }))}
                      className="app-input w-full min-[600px]:w-40"
                    />
                  </div>
                  <div className="w-full min-[600px]:w-auto">
                    <label className="app-label">Period end</label>
                    <input
                      type="date"
                      value={period.end}
                      onChange={e => setPeriod(p => ({ ...p, end: e.target.value }))}
                      className="app-input w-full min-[600px]:w-40"
                    />
                  </div>
                  <Button variant="secondary" size="sm" onClick={handleOpenStatement} disabled={busy}>
                    <CalendarDays className="h-3.5 w-3.5" />
                    Generate &amp; save
                  </Button>
                  {canSendStatements && (
                    <Button variant="primary" size="sm" onClick={handleSendStatement} disabled={busy}>
                      <Send className="h-3.5 w-3.5" />
                      Email statement
                    </Button>
                  )}
                  <span className="text-2xs text-slate-400">
                    Defaults to the current month when dates are blank.
                  </span>
                </div>

                <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 overflow-hidden dark:divide-white/[0.06] dark:border-white/[0.08]">
                  {statements.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-400">No archived supplier statements yet.</div>
                  ) : (
                    statements.map(s => (
                      <div key={s.statementId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                        <div>
                          <div className="font-mono font-bold text-slate-900 dark:text-white">
                            {s.periodStart} → {s.periodEnd}
                          </div>
                          <div className="text-2xs text-slate-500">
                            Opening {money(s.openingBalance)} · Closing {money(s.closingBalance)} ·{' '}
                            {s.emailedAt ? `Emailed ${new Date(s.emailedAt).toLocaleDateString()}` : 'Not emailed'}
                          </div>
                        </div>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => handleViewSavedStatement(s.statementId)}
                        >
                          <FileText className="h-3.5 w-3.5" />
                          View snapshot
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Secure File Upload Modal linked to Vendor */}
      <SecureUploadModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        defaultEntityType="vendor"
        defaultEntityId={selectedVendor.id}
        onUploaded={async () => {
          triggerShortcutNotice('File uploaded to supplier profile');
          await loadVendorDetail(selectedVendor.id);
        }}
      />

      {/* Supplier Statement Preview Modal */}
      <ModalShell open={Boolean(statementData)} onClose={() => setStatementData(null)} size="3xl">
        <ModalHeader
          title={`Supplier Statement — ${statementData?.vendorName ?? ''}`}
          subtitle={statementData?.vendorCode ? `Code: ${statementData.vendorCode}` : undefined}
          icon={<FileText className="h-4 w-4" />}
          onClose={() => setStatementData(null)}
        />
        {statementData && (
          <>
            <ModalBody className="space-y-4">
              <div className="flex flex-col min-[600px]:flex-row justify-between gap-3 font-mono border-b border-slate-200 dark:border-white/[0.08] pb-3 text-xs">
                <div>
                  <div className="font-bold text-sm font-sans text-slate-900 dark:text-white">
                    {statementData.vendorName}
                  </div>
                  <div className="text-slate-500">
                    Period: {statementData.periodStart} to {statementData.periodEnd}
                  </div>
                  {statementData.remitToAddress && (
                    <div className="text-slate-500 flex items-center gap-1 mt-1">
                      <MapPin className="w-3 h-3" /> {statementData.remitToAddress}
                    </div>
                  )}
                </div>
                <div className="min-[600px]:text-right">
                  <div className="text-slate-600 dark:text-slate-300">
                    Opening AP: {formatCurrency(statementData.openingBalance, statementData.currencyCode || currency)}
                  </div>
                  <div className="font-bold text-sm text-rose-600 dark:text-rose-400">
                    Closing AP: {formatCurrency(statementData.closingBalance, statementData.currencyCode || currency)}
                  </div>
                </div>
              </div>
              <div className="surface overflow-hidden">
                {isMobileLayout ? (
                  <div className="compact-txn-list p-3">
                    {(statementData.lines || []).map((l: any, idx: number) => (
                      <CompactTransactionCard
                        key={idx}
                        onClick={() => {
                          setStatementData(null);
                          navigateByRecordReference({
                            number: l.number,
                            recordId: l.recordId,
                            recordType: l.recordType || l.type,
                            setCurrentView,
                          });
                        }}
                        primaryId={l.number}
                        subtitle={l.type}
                        currencyTag={
                          statementData.currencyCode && statementData.currencyCode !== currency
                            ? statementData.currencyCode
                            : null
                        }
                        amount={formatCurrency(l.runningBalance, statementData.currencyCode || currency)}
                        amountTone={l.runningBalance > 0 ? 'open' : 'paid'}
                        meta={
                          <CompactTxnMeta
                            items={[
                              formatCompactTxnDate(l.date),
                              l.type,
                              l.charge > 0
                                ? `Bills ${formatCurrency(l.charge, statementData.currencyCode || currency)}`
                                : null,
                              l.credit > 0
                                ? `Payments / Credits -${formatCurrency(l.credit, statementData.currencyCode || currency)}`
                                : null,
                            ]}
                          />
                        }
                      />
                    ))}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase tracking-wider font-bold text-2xs border-b border-slate-200 dark:border-slate-800 select-none">
                        <tr>
                          <th className="px-4 py-3">Date</th>
                          <th className="px-4 py-3">Type</th>
                          <th className="px-4 py-3">Doc #</th>
                          <th className="px-4 py-3 numeric-cell">Bills</th>
                          <th className="px-4 py-3 numeric-cell">Payments/Credits</th>
                          <th className="px-4 py-3 numeric-cell">Balance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                        {(statementData.lines || []).map((l: any, idx: number) => (
                          <tr key={idx} className="transition-colors hover:bg-slate-50 dark:hover:bg-slate-850/50">
                            <td className="px-4 py-3 text-slate-500 whitespace-nowrap">{l.date}</td>
                            <td className="px-4 py-3 font-sans font-semibold text-slate-900 dark:text-white">{l.type}</td>
                            <td className="px-4 py-3 whitespace-nowrap">
                              <RecordNumberLink
                                number={l.number}
                                showIcon
                                title={`Open & highlight ${l.number}`}
                                onClick={() => {
                                  setStatementData(null);
                                  navigateByRecordReference({
                                    number: l.number,
                                    recordId: l.recordId,
                                    recordType: l.recordType || l.type,
                                    setCurrentView,
                                  });
                                }}
                              />
                            </td>
                            <td className="px-4 py-3 numeric-cell tabular-nums">
                              {l.charge > 0 ? formatCurrency(l.charge, statementData.currencyCode || currency) : '—'}
                            </td>
                            <td className="px-4 py-3 numeric-cell tabular-nums text-emerald-600 dark:text-emerald-400">
                              {l.credit > 0 ? `-${formatCurrency(l.credit, statementData.currencyCode || currency)}` : '—'}
                            </td>
                            <td className="px-4 py-3 numeric-cell tabular-nums font-bold">
                              {formatCurrency(l.runningBalance, statementData.currencyCode || currency)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              {statementData.aging && (
                <div className="grid grid-cols-2 min-[600px]:grid-cols-5 gap-2">
                  <AgingCell label="Current" value={money(statementData.aging.current)} />
                  <AgingCell label="1–30" value={money(statementData.aging.days1To30)} />
                  <AgingCell label="31–60" value={money(statementData.aging.days31To60)} />
                  <AgingCell label="61–90" value={money(statementData.aging.days61To90)} />
                  <AgingCell label="90+" value={money(statementData.aging.daysOver90)} danger />
                </div>
              )}
            </ModalBody>
            <ModalFooter
              right={
                <>
                  <Button variant="secondary" onClick={() => setStatementData(null)}>
                    Close
                  </Button>
                  <Button variant="primary" onClick={handlePrintStatement}>
                    <Printer className="h-3.5 w-3.5" />
                    Download PDF
                  </Button>
                </>
              }
            />
          </>
        )}
      </ModalShell>

      <SendDocumentModal
        open={Boolean(sendStatementDoc)}
        onClose={() => setSendStatementDoc(null)}
        document={sendStatementDoc}
      />
    </PageShell>
  );
};

const AgingCell: React.FC<{ label: string; value: string; danger?: boolean }> = ({
  label,
  value,
  danger,
}) => (
  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-white/[0.08] dark:bg-white/[0.03]">
    <div className="text-2xs font-bold uppercase tracking-wide text-slate-400">{label}</div>
    <div
      className={`mt-0.5 font-mono text-xs font-bold tabular-nums ${
        danger ? 'text-rose-600 dark:text-rose-400' : 'text-slate-800 dark:text-slate-100'
      }`}
    >
      {value}
    </div>
  </div>
);
