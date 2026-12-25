import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AiAssistPanel } from '../ai/AiAssistPanel';
import { createPortal } from 'react-dom';
import { useAccounting } from '../../context/AccountingContext';
import { downloadSafeCsv } from '../../utils/csv';
import { useAuth } from '../../context/AuthContext';
import { ACCOUNTING_UPDATED_EVENT } from '../../services/accountingApi';
import {
  OPEN_CUSTOMER_EVENT,
  consumePendingCustomer,
  consumePendingViewTabTarget,
  navigateByRecordReference,
  openCustomerStatementTarget,
  openInvoiceRecord,
} from '../../services/recordNavigation';
import { canAccessView } from '../../config/viewPermissions';
import { RecordNumberLink } from '../common/RecordNumberLink';
import {
  ApiCustomer,
  ApiCustomerSegment,
  ApiInvoice,
  ApiPriceList,
  commercialApi,
} from '../../services/commercialApi';
import {
  schoolLocationsApi,
  type SchoolDistrictItem,
  type SchoolZoneItem,
} from '../../services/schoolLocationsApi';
import { SchoolLocationQuickAdd } from '../contracts/SchoolLocationQuickAdd';
import { AttachmentItem, documentsApi } from '../../services/documentsApi';
import {
  transportReserveApi,
  type CustomerTransportReserveSummary,
} from '../../services/transportReserveApi';
import { CustomerBranch, customerBranchApi } from '../../services/v2Api';
import { DocumentPreviewKind, mapApiPreviewToModel } from '../../types/documents';
import { formatCurrency } from '../../utils/currency';
import { appDialog } from '../../design-system';
import { AdvancedActionsMenu } from '../actions/AdvancedActionsMenu';
import { resolveActions } from '../../actions/evaluateActions';
import type { ActionEligibilityContext, AdvancedActionDefinition } from '../../actions/types';
import { CustomerContactsTab } from '../customers/CustomerContactsTab';
import { CustomerBranchesTab } from '../customers/CustomerBranchesTab';
import { CustomerPricingTab } from '../customers/pricing/CustomerPricingTab';
import { CustomerCrm360Tab } from '../customers/CustomerCrm360Tab';
import { CustomerCommunicationHistoryPanel } from '../notifications/CustomerCommunicationHistoryPanel';
import { SecureUploadModal } from '../modals/SecureUploadModal';
import { SendDocumentModal, type SendDocumentPayload } from '../modals/SendDocumentModal';
import { CustomerStatementModal } from '../modals/CustomerStatementModal';
import { ExcelImportModal } from '../modals/ExcelImportModal';
import { excelApi } from '../../services/excelApi';
import { generatePdfFileFromPrimeDoc } from '../../services/whatsappDelivery';
import {
  Button,
  EmptyState,
  FormField,
  InlineAlert,
  LoadingState,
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
  PageHeader,
  PageShell,
  StatusBadge,
  Tabs,
  type Tone,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';

import {
  ArrowLeft,
  ArrowUpRight,
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Eye,
  FileText,
  FolderOpen,
  Hash,
  Loader2,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Plus,
  Search,
  ShieldCheck,
  Truck,
  Upload,
  User,
  Users,
} from 'lucide-react';

import { CustomerContractsTab } from '../customers/CustomerContractsTab';
import { CustomerAdvancesTab } from '../customers/CustomerAdvancesTab';
import { Customer360IntelligenceTab } from '../customers/Customer360IntelligenceTab';

type DetailTab = 'invoices' | 'statements' | 'open' | 'intelligence_360' | 'crm_360' | 'contacts_branches' | 'communications' | 'permits_fx' | 'pricing' | 'contracts' | 'advances';
type ListFilter = 'all' | 'active' | 'balance' | 'hold';

function initialsFor(name: string): string {
  const parts = String(name || 'C').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'CU';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function customerStatusTone(status: string): Tone {
  const s = (status || '').toLowerCase();
  if (s === 'active') return 'success';
  if (s === 'blocked') return 'danger';
  return 'neutral';
}

function invoicePaymentTone(inv: ApiInvoice, today: string): { label: string; tone: Tone } {
  if (inv.status === 'voided') return { label: 'Voided', tone: 'neutral' };
  if (inv.balanceDue <= 0 || inv.status === 'paid') return { label: 'Paid', tone: 'success' };
  if (inv.dueDate && inv.dueDate < today && !inv.isSalesReceipt) return { label: 'Overdue', tone: 'danger' };
  if (inv.amountPaid > 0 && inv.balanceDue > 0) return { label: 'Partial', tone: 'warning' };
  return { label: inv.isSalesReceipt ? 'Receipt' : 'Unpaid', tone: 'warning' };
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export const CustomersView: React.FC = () => {
  const {
    companyProfile,
    setCurrentView,
    triggerShortcutNotice,
    openDocumentPreview,
    setIsNewCustomerOpen,
    activeFinancialYear,
    setActiveFinancialYearId,
  } = useAccounting();
  const { activeCompany, hasPermission, authenticated, permissions } = useAuth();
  const { width: viewportWidth } = useResponsiveHeader();
  const isMobileView = viewportWidth < 1200;
  const currency = companyProfile.currency || 'K';
  const canWrite = hasPermission('customers:write');
  const canChangeCredit = hasPermission('customers:change_credit_limit');
  const canAllocate = hasPermission('payments:allocate');
  const canSendStatements = hasPermission('statements:send');
  const canRevalueFx = hasPermission('fx:revalue');
  const canUpload = hasPermission('attachments:write');
  const canReadTransportReserve = hasPermission('transport_reserve:read');

  const initialCustCache = useMemo(
    () =>
      getViewCache<{ customers: ApiCustomer[]; invoices: ApiInvoice[]; permits: any[] }>(
        'customers:list',
        activeCompany?.id
      ),
    [activeCompany?.id]
  );

  const [customers, setCustomers] = useState<ApiCustomer[]>(() => initialCustCache?.customers ?? []);
  const [invoices, setInvoices] = useState<ApiInvoice[]>(() => initialCustCache?.invoices ?? []);
  const [permits, setPermits] = useState<any[]>(() => initialCustCache?.permits ?? []);
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(
    () => initialCustCache?.customers?.[0]?.id ?? null
  );
  const [viewMode, setViewMode] = useState<'list' | 'detail'>('list');

  // Directory filters, pagination, and hover preview card
  const [searchQuery, setSearchQuery] = useState('');
  const [customerSort, setCustomerSort] = useState<'default' | 'name_asc' | 'balance_desc' | 'balance_asc' | 'code_asc'>('default');
  const [listFilter, setListFilter] = useState<ListFilter>('all');
  const [listPage, setListPage] = useState(1);
  const LIST_PAGE_SIZE = 15;
  const [hoveredCustomer, setHoveredCustomer] = useState<ApiCustomer | null>(null);
  const [hoverPos, setHoverPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const hoverTimerRef = useRef<number | null>(null);
  const hoverRafRef = useRef<number | null>(null);
  const hoveredCustomerIdRef = useRef<number | null>(null);
  const hoverCursorRef = useRef<{ x: number; y: number } | null>(null);
  const hoverCardRef = useRef<HTMLDivElement | null>(null);

  const [loading, setLoading] = useState(() => !initialCustCache);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [importExcelOpen, setImportExcelOpen] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);

  const handleExportExcel = useCallback(async () => {
    setErrorMsg(null);
    setExportingExcel(true);
    try {
      await excelApi.exportEntity('customers');
      triggerShortcutNotice('Exported customers to Excel (.xlsx).', 'success');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to export customers to Excel.');
    } finally {
      setExportingExcel(false);
    }
  }, [triggerShortcutNotice]);

  // Detail state
  const [detailTab, setDetailTab] = useState<DetailTab>('invoices');
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [invoiceSort, setInvoiceSort] = useState<'date_desc' | 'date_asc' | 'total_desc' | 'balance_desc'>('date_desc');
  const [invoicePage, setInvoicePage] = useState(1);
  const INV_PAGE_SIZE = 8;

  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const actionsMenuRef = useRef<HTMLDivElement | null>(null);

  const [creditProfile, setCreditProfile] = useState<any | null>(null);
  const [customerTransportReserve, setCustomerTransportReserve] = useState<CustomerTransportReserveSummary | null>(null);
  const [customerBranches, setCustomerBranches] = useState<CustomerBranch[]>([]);
  const [customerAttachments, setCustomerAttachments] = useState<AttachmentItem[]>([]);
  const [uploadOpen, setUploadOpen] = useState(false);

  const [editingCust, setEditingCust] = useState(false);
  const [customerSegments, setCustomerSegments] = useState<ApiCustomerSegment[]>([]);
  const [priceLists, setPriceLists] = useState<ApiPriceList[]>([]);
  const [schoolDistricts, setSchoolDistricts] = useState<SchoolDistrictItem[]>([]);
  const [schoolZones, setSchoolZones] = useState<SchoolZoneItem[]>([]);
  const [editForm, setEditForm] = useState({
    companyName: '',
    name: '',
    email: '',
    phone: '',
    creditLimit: '',
    billingAddress: '',
    shippingAddress: '',
    dateJoined: '',
    customerSegmentId: '',
    priceListId: '',
    districtId: '',
    zoneId: '',
  });
  const [unappliedPayments, setUnappliedPayments] = useState<any[]>([]);
  const [statements, setStatements] = useState<any[]>([]);
  const [allocation, setAllocation] = useState({ paymentId: '', invoiceId: '', amount: '' });
  const [showFxPanel, setShowFxPanel] = useState(false);
  const [fx, setFx] = useState<{
    asOfDate: string;
    currencyCode: string;
    preview: any | null;
    runs: any[];
  }>({ asOfDate: new Date().toISOString().slice(0, 10), currencyCode: '', preview: null, runs: [] });
  const [busy, setBusy] = useState(false);

  // Reseller Permit Modal
  const [showAddPermit, setShowAddPermit] = useState(false);
  const [newPermit, setNewPermit] = useState({ permitNumber: '', jurisdiction: 'ZM', expiresAt: '', notes: '' });

  // Unified Statement Modal Target
  const [statementModalTarget, setStatementModalTarget] = useState<{
    customerId: number;
    periodStart?: string;
    periodEnd?: string;
    statementType: 'individual' | 'consolidated';
    branchId: number | null;
    saveSnapshotOnOpen: boolean;
  } | null>(null);
  const [statementPeriod, setStatementPeriod] = useState({ start: '', end: '' });
  const [statementType, setStatementType] = useState<'individual' | 'consolidated'>('individual');
  const [statementBranchId, setStatementBranchId] = useState<number | null>(null);
  const [sendStatementDoc, setSendStatementDoc] = useState<SendDocumentPayload | null>(null);

  const todayStr = useMemo(() => new Date().toISOString().slice(0, 10), []);

  const loadData = useCallback(async () => {
    const cached = getViewCache<{ customers: ApiCustomer[]; invoices: ApiInvoice[]; permits: any[] }>(
      'customers:list',
      activeCompany?.id
    );
    if (!cached) {
      setLoading(true);
    }
    setErrorMsg(null);
    try {
      const [custs, invs, perms, segs, pls, dists, zns] = await Promise.all([
        commercialApi.listCustomers(),
        commercialApi.listInvoices(),
        commercialApi.listResellerPermits().catch(() => []),
        commercialApi.listCustomerSegments().catch(() => []),
        commercialApi.listPriceLists().catch(() => []),
        schoolLocationsApi.listDistricts(false).catch(() => []),
        schoolLocationsApi.listZones({ includeInactive: false }).catch(() => []),
      ]);
      setCustomers(custs);
      setInvoices(invs);
      setPermits(perms);
      setCustomerSegments(segs);
      setPriceLists(pls);
      setSchoolDistricts(dists);
      setSchoolZones(zns);
      setViewCache('customers:list', { customers: custs, invoices: invs, permits: perms }, activeCompany?.id);
      setSelectedCustomerId(prev =>
        prev && custs.some(c => c.id === prev) ? prev : custs[0]?.id ?? null
      );
    } catch (err: any) {
      const msg = err?.message || 'Unable to load customers';
      setErrorMsg(msg);
      triggerShortcutNotice(msg, 'error', { actionLabel: 'Retry', onAction: () => { void loadData(); } });
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id, triggerShortcutNotice]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    const onUpdated = () => loadData();
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
  }, [loadData]);

  // Cross-view record open (e.g. a quotation or invoice linking to its customer).
  useEffect(() => {
    const applyOpen = (customerId: number) => {
      if (Number.isInteger(customerId) && customerId > 0) {
        setSelectedCustomerId(customerId);
        setViewMode('detail');
        setHoveredCustomer(null);
      }
    };
    const onOpen = (e: Event) => applyOpen(Number((e as CustomEvent).detail?.customerId));
    window.addEventListener(OPEN_CUSTOMER_EVENT, onOpen);
    if (customers.length > 0) {
      const pending = consumePendingCustomer();
      if (pending != null) applyOpen(pending);
    }
    return () => window.removeEventListener(OPEN_CUSTOMER_EVENT, onOpen);
  }, [customers]);

  useEffect(() => {
    const applyTab = (tab?: string) => {
      if (tab === 'segments_pricing') {
        setCurrentView('segments-pricing');
      } else if (tab === 'intelligence_360') {
        setDetailTab('intelligence_360');
      }
    };
    const pending = consumePendingViewTabTarget('customers');
    if (pending?.tab) applyTab(pending.tab);
    const onTab = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.view === 'customers') applyTab(detail?.tab);
    };
    window.addEventListener('pms:open-view-tab', onTab);
    return () => window.removeEventListener('pms:open-view-tab', onTab);
  }, [setCurrentView]);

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

  const loadCustomerDetail = useCallback(async (customerId: number) => {
    try {
      const [profile, unapplied, history, branchesRes, attachments, reserveSummary] = await Promise.all([
        commercialApi.getCustomerCreditProfile(customerId).catch(() => null),
        commercialApi.listUnappliedPayments(customerId).catch(() => []),
        commercialApi.listCustomerStatements(customerId).catch(() => []),
        customerBranchApi.list(customerId, false).catch(() => ({ branches: [] as CustomerBranch[] })),
        documentsApi.listAttachments('customer', customerId).catch(() => [] as AttachmentItem[]),
        canReadTransportReserve
          ? transportReserveApi.getCustomerSummary(customerId).catch(() => null)
          : Promise.resolve(null),
      ]);
      setCreditProfile(profile);
      setUnappliedPayments(unapplied);
      setStatements(history);
      setCustomerBranches(branchesRes.branches || []);
      setCustomerAttachments(attachments);
      setCustomerTransportReserve(reserveSummary);
      setAllocation({ paymentId: '', invoiceId: '', amount: '' });
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load customer credit details');
    }
  }, [canReadTransportReserve]);

  useEffect(() => {
    if (selectedCustomerId && viewMode === 'detail') {
      loadCustomerDetail(selectedCustomerId);
    } else if (!selectedCustomerId) {
      setCreditProfile(null);
      setCustomerTransportReserve(null);
      setUnappliedPayments([]);
      setStatements([]);
      setCustomerBranches([]);
      setCustomerAttachments([]);
    }
  }, [selectedCustomerId, viewMode, loadCustomerDetail]);

  useEffect(() => {
    if (!showFxPanel || !canRevalueFx) return;
    commercialApi
      .listFxRevaluationRuns()
      .then(runs => setFx(p => ({ ...p, runs })))
      .catch(() => undefined);
  }, [showFxPanel, canRevalueFx]);

  // Directory calculations
  const invoiceCountsByCustomer = useMemo(() => {
    const map = new Map<number, { total: number; open: number; overdue: number }>();
    for (const inv of invoices) {
      if (inv.status === 'voided') continue;
      if (
        activeFinancialYear &&
        (inv.invoiceDate < activeFinancialYear.startDate || inv.invoiceDate > activeFinancialYear.endDate)
      ) {
        continue;
      }
      const entry = map.get(inv.customerId) || { total: 0, open: 0, overdue: 0 };
      entry.total += 1;
      if (inv.balanceDue > 0) {
        entry.open += 1;
        if (inv.dueDate && inv.dueDate < todayStr && !inv.isSalesReceipt) entry.overdue += 1;
      }
      map.set(inv.customerId, entry);
    }
    return map;
  }, [invoices, todayStr, activeFinancialYear]);

  const filteredCustomers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = customers.filter(c => {
      const matchesQ =
        !q ||
        c.companyName.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.customerCode.toLowerCase().includes(q);
      if (!matchesQ) return false;
      if (listFilter === 'active') return c.customerStatus === 'active';
      if (listFilter === 'balance') return c.balance > 0;
      if (listFilter === 'hold') return c.customerStatus === 'blocked' || c.customerStatus === 'inactive';
      return true;
    });
    if (customerSort === 'name_asc') return [...filtered].sort((a, b) => String(a.companyName || '').localeCompare(String(b.companyName || '')));
    if (customerSort === 'balance_desc') return [...filtered].sort((a, b) => Number(b.balance || 0) - Number(a.balance || 0));
    if (customerSort === 'balance_asc') return [...filtered].sort((a, b) => Number(a.balance || 0) - Number(b.balance || 0));
    if (customerSort === 'code_asc') return [...filtered].sort((a, b) => String(a.customerCode || '').localeCompare(String(b.customerCode || '')));
    return filtered;
  }, [customers, searchQuery, listFilter, customerSort]);

  useEffect(() => {
    setListPage(1);
  }, [searchQuery, listFilter, customerSort]);

  const totalListPages = Math.max(1, Math.ceil(filteredCustomers.length / LIST_PAGE_SIZE));
  const pagedCustomers = filteredCustomers.slice((listPage - 1) * LIST_PAGE_SIZE, listPage * LIST_PAGE_SIZE);

  const selectedCustomer = customers.find(c => c.id === selectedCustomerId) || null;
  const custCurrency = selectedCustomer?.currencyCode || currency;

  const customerInvoices = useMemo(
    () =>
      selectedCustomer
        ? invoices.filter(
            i =>
              i.customerId === selectedCustomer.id &&
              i.status !== 'voided' &&
              (!activeFinancialYear ||
                (i.invoiceDate >= activeFinancialYear.startDate && i.invoiceDate <= activeFinancialYear.endDate))
          )
        : [],
    [invoices, selectedCustomer, activeFinancialYear]
  );

  const openInvoices = useMemo(
    () => customerInvoices.filter(i => i.balanceDue > 0 && !i.isSalesReceipt),
    [customerInvoices]
  );

  const customerPermits = useMemo(
    () => (selectedCustomer ? permits.filter(p => p.customerId === selectedCustomer.id) : []),
    [permits, selectedCustomer]
  );

  // Segmented invoice breakdown (Paid vs Due vs Overdue) for the top summary card
  const invoiceBreakdown = useMemo(() => {
    let totalValue = 0;
    let paidValue = 0;
    let paidCount = 0;
    let dueValue = 0;
    let dueCount = 0;
    let overdueValue = 0;
    let overdueCount = 0;
    let totalGrossProfit = 0;

    for (const inv of customerInvoices) {
      totalValue += Number(inv.total || 0);
      totalGrossProfit += Number(inv.grossProfit || 0);
      const paidAmt = Number(inv.amountPaid || 0);
      const dueAmt = Math.max(0, Number(inv.balanceDue || 0));
      if (dueAmt <= 0 || inv.status === 'paid') {
        paidCount += 1;
        paidValue += Number(inv.total || 0);
      } else if (inv.dueDate && inv.dueDate < todayStr && !inv.isSalesReceipt) {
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
      totalGrossProfit,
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
  }, [customerInvoices, todayStr]);

  const activeDetailInvoices = useMemo(() => {
    const base = detailTab === 'open' ? openInvoices : customerInvoices;
    const q = invoiceSearch.trim().toLowerCase();
    const filtered = base.filter(inv => {
      if (!q) return true;
      return (
        inv.invoiceNumber.toLowerCase().includes(q) ||
        inv.notes.toLowerCase().includes(q) ||
        inv.status.toLowerCase().includes(q)
      );
    });
    return [...filtered].sort((a, b) => {
      if (invoiceSort === 'date_asc') return a.invoiceDate.localeCompare(b.invoiceDate);
      if (invoiceSort === 'total_desc') return b.total - a.total;
      if (invoiceSort === 'balance_desc') return b.balanceDue - a.balanceDue;
      return b.invoiceDate.localeCompare(a.invoiceDate);
    });
  }, [detailTab, openInvoices, customerInvoices, invoiceSearch, invoiceSort]);

  useEffect(() => {
    setInvoicePage(1);
  }, [detailTab, invoiceSearch, invoiceSort, selectedCustomerId]);

  const totalInvoicePages = Math.max(1, Math.ceil(activeDetailInvoices.length / INV_PAGE_SIZE));
  const pagedDetailInvoices = activeDetailInvoices.slice(
    (invoicePage - 1) * INV_PAGE_SIZE,
    invoicePage * INV_PAGE_SIZE
  );

  const activeCount = useMemo(() => customers.filter(c => c.customerStatus === 'active').length, [customers]);
  const holdCount = useMemo(
    () => customers.filter(c => c.customerStatus === 'blocked' || c.customerStatus === 'inactive').length,
    [customers]
  );

  const billingBranch = useMemo(
    () => customerBranches.find(b => b.isBillingDefault && b.isActive) || customerBranches.find(b => b.isActive) || null,
    [customerBranches]
  );
  const shippingBranch = useMemo(
    () => customerBranches.find(b => b.isShippingDefault && b.isActive) || null,
    [customerBranches]
  );

  // Hover card anchors to the mouse cursor (offset so it never covers the
  // pointer), flipping to the left/above near viewport edges and clamped
  // inside the viewport. Width matches the card's w-[348px]; height uses the
  // rendered card height when available so it always stays fully on-screen.
  const placeHoverCardAtCursor = useCallback((x: number, y: number) => {
    const cardW = 348;
    const cardH = hoverCardRef.current?.offsetHeight || 280;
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
    hoveredCustomerIdRef.current = null;
    setHoveredCustomer(null);
  }, []);

  useEffect(() => {
    if (!hoveredCustomer) return;
    const dismissOnScroll = () => handleRowHoverEnd();
    window.addEventListener('scroll', dismissOnScroll, true);
    return () => window.removeEventListener('scroll', dismissOnScroll, true);
  }, [hoveredCustomer, handleRowHoverEnd]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
      if (hoverRafRef.current !== null) window.cancelAnimationFrame(hoverRafRef.current);
    };
  }, []);

  const handleRowHoverStart = (
    cust: ApiCustomer,
    el: HTMLElement,
    clientX?: number,
    clientY?: number
  ) => {
    if (isMobileView) return;
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    if (clientX !== undefined && clientY !== undefined) {
      hoverCursorRef.current = { x: clientX, y: clientY };
    } else {
      const rect = el.getBoundingClientRect();
      hoverCursorRef.current = { x: rect.left + 80, y: rect.bottom };
    }
    hoverTimerRef.current = window.setTimeout(() => {
      hoveredCustomerIdRef.current = cust.id;
      const anchor = hoverCursorRef.current ?? { x: 24, y: 24 };
      setHoverPos(placeHoverCardAtCursor(anchor.x, anchor.y));
      setHoveredCustomer(cust);
    }, 110);
  };

  // While waiting or visible, track the mouse cursor across the row
  // (rAF-throttled so mousemove does not re-render the view per event).
  const handleRowHoverMove = (e: React.MouseEvent<HTMLElement>) => {
    const { clientX, clientY } = e;
    hoverCursorRef.current = { x: clientX, y: clientY };
    if (hoveredCustomerIdRef.current === null) return;
    if (hoverRafRef.current !== null) return;
    hoverRafRef.current = window.requestAnimationFrame(() => {
      hoverRafRef.current = null;
      if (hoveredCustomerIdRef.current !== null && hoverCursorRef.current) {
        setHoverPos(placeHoverCardAtCursor(hoverCursorRef.current.x, hoverCursorRef.current.y));
      }
    });
  };

  const openCustomerProfile = (custId: number) => {
    handleRowHoverEnd();
    setSelectedCustomerId(custId);
    setDetailTab('invoices');
    setStatementType('individual');
    setStatementBranchId(null);
    setStatementModalTarget(null);
    setEditingCust(false);
    setActionsMenuOpen(false);
    setViewMode('detail');
  };

  const handleOpenStatement = (
    customerId: number,
    periodStart?: string,
    periodEnd?: string,
    opts?: { statementType?: 'individual' | 'consolidated'; branchId?: number | null; saveSnapshot?: boolean }
  ) => {
    const nextType = opts?.statementType ?? statementType;
    const nextBranchId =
      nextType === 'consolidated'
        ? null
        : opts && 'branchId' in opts
          ? (opts.branchId ?? null)
          : statementBranchId;
    const resolvedStart = periodStart || statementPeriod.start || undefined;
    const resolvedEnd = periodEnd || statementPeriod.end || undefined;
    setStatementType(nextType);
    setStatementBranchId(nextBranchId);

    if (canAccessView('customer-statement', permissions)) {
      openCustomerStatementTarget({
        customerId,
        periodStart: resolvedStart,
        periodEnd: resolvedEnd,
        statementType: nextType,
        branchId: nextBranchId,
        saveSnapshot: opts?.saveSnapshot ?? false,
      });
      setCurrentView('customer-statement');
      return;
    }

    setStatementModalTarget({
      customerId,
      periodStart: resolvedStart,
      periodEnd: resolvedEnd,
      statementType: nextType,
      branchId: nextBranchId,
      saveSnapshotOnOpen: opts?.saveSnapshot ?? true,
    });
  };

  const handleEmailStatement = async (
    customerId: number,
    opts?: { statementType?: 'individual' | 'consolidated'; branchId?: number | null }
  ) => {
    if (!canSendStatements) {
      setErrorMsg('You do not have permission to send statements.');
      return;
    }
    const targetType = opts?.statementType ?? statementType;
    const targetBranchId =
      targetType === 'consolidated'
        ? null
        : opts && 'branchId' in opts
          ? (opts.branchId ?? null)
          : statementBranchId;
    const targetScope =
      targetType === 'consolidated'
        ? 'consolidated'
        : customerBranches.length > 0
          ? targetBranchId != null
            ? 'branch'
            : 'head_office'
          : 'individual';
    try {
      setBusy(true);
      const cust = customers.find(c => c.id === customerId) || selectedCustomer;
      const pStart = statementPeriod.start || undefined;
      const pEnd = statementPeriod.end || undefined;
      const stmt = await commercialApi.getCustomerStatement(customerId, {
        saveSnapshot: true,
        periodStart: pStart,
        periodEnd: pEnd,
        statementType: targetType,
        scope: targetScope,
        branchId: targetBranchId,
      });
      const stmtCur = stmt.currencyCode || currency;
      const stmtLines = Array.isArray(stmt.lines) ? stmt.lines : [];
      const totalDebit = stmtLines.reduce((s: number, l: any) => s + (Number(l.charge) || 0), 0);
      const totalCredit = stmtLines.reduce((s: number, l: any) => s + (Number(l.credit) || 0), 0);
      const scopeLabel =
        stmt.accountLabel ||
        (stmt.statementType === 'consolidated'
          ? 'Consolidated Institution Statement'
          : stmt.branchName || 'Head Office');
      setSendStatementDoc({
        documentType:
          stmt.statementType === 'consolidated'
            ? 'Consolidated Institution Statement'
            : 'Customer Statement',
        documentNumber: `STMT-${cust?.customerCode || customerId}`,
        title: `${scopeLabel} · ${stmt.periodStart} to ${stmt.periodEnd}`,
        documentKind: 'customer_statement',
        documentId: customerId,
        customerId,
        periodStart: stmt.periodStart,
        periodEnd: stmt.periodEnd,
        sourceModule: 'customers_statement',
        recipientName: cust?.companyName || stmt.customerName || undefined,
        recipientEmail: cust?.email || undefined,
        recipientPhone: stmt.customerPhone || cust?.phone || undefined,
        amountLabel: formatCurrency(Number(stmt.closingBalance) || 0, stmtCur),
        dateLabel: `${stmt.periodStart} to ${stmt.periodEnd}`,
        summaryText: [
          `Scope: ${scopeLabel}`,
          `Opening Balance: ${formatCurrency(Number(stmt.openingBalance) || 0, stmtCur)}`,
          ...(stmt.statementType === 'consolidated' && stmt.headOfficeBalance !== undefined
            ? [`Head Office Balance: ${formatCurrency(Number(stmt.headOfficeBalance) || 0, stmtCur)}`]
            : []),
          `Closing Balance: ${formatCurrency(Number(stmt.closingBalance) || 0, stmtCur)}`,
        ].join('\n'),
        resolvePdfFile: async () =>
          generatePdfFileFromPrimeDoc({
            type: 'ACCOUNT_STATEMENT',
            fileName: `statement-${cust?.customerCode || customerId}-${stmt.statementType === 'consolidated' ? 'consolidated' : stmt.branchCode || 'ho'}-${stmt.periodEnd}.pdf`,
            companyName: companyProfile.name,
            data: {
              type: 'ACCOUNT_STATEMENT',
              number: `STMT-${cust?.customerCode || customerId}`,
              statementNumber: `STMT-${cust?.customerCode || customerId}`,
              date: stmt.periodEnd,
              clientName: stmt.customerName || cust?.companyName || '',
              customerName: stmt.customerName || cust?.companyName || '',
              customerCode: stmt.customerCode || cust?.customerCode || undefined,
              address: stmt.billingAddress || cust?.billingAddress || companyProfile.address || '',
              phone: stmt.customerPhone || cust?.phone || companyProfile.phone || '',
              email: stmt.customerEmail || cust?.email || undefined,
              statementType: stmt.statementType,
              statementScope: stmt.scope,
              accountLabel: stmt.accountLabel,
              headOfficeBalance: stmt.headOfficeBalance,
              accounts: Array.isArray(stmt.accounts) ? stmt.accounts : undefined,
              branchLabel:
                stmt.statementType === 'consolidated'
                  ? 'Consolidated Institution'
                  : stmt.scope === 'head_office'
                    ? 'Head Office'
                    : stmt.branchName || undefined,
              branchName: stmt.branchName || undefined,
              branchAccountCode: stmt.branchCode || undefined,
              branchAddress: stmt.branchAddress || undefined,
              branchPhone: stmt.branchPhone || undefined,
              openingBalance: Number(stmt.openingBalance) || 0,
              closingBalance: Number(stmt.closingBalance) || 0,
              finalBalance: Number(stmt.closingBalance) || 0,
              startDate: stmt.periodStart,
              endDate: stmt.periodEnd,
              totalInvoiced: Number(stmt.totalInvoiced ?? totalDebit) || 0,
              totalReceived:
                Number(stmt.totalPaid ?? 0) + Number(stmt.totalCredits ?? 0) || totalCredit,
              totalDebit,
              totalCredit,
              currency: stmtCur,
              transactions: stmtLines.map((l: any) => ({
                date: l.date,
                reference: l.number,
                description: l.description || l.type,
                debit: Number(l.charge) || 0,
                credit: Number(l.credit) || 0,
                runningBalance: Number(l.runningBalance) || 0,
                accountKey: l.accountKey,
                accountLabel: l.accountLabel,
                branchId: l.branchId ?? null,
                branchName: l.branchName ?? null,
                branchCode: l.branchCode ?? null,
                payerBranchLabel: l.payerBranchLabel ?? null,
                targetBranchLabel: l.targetBranchLabel ?? null,
                isCrossBranch: Boolean(l.isCrossBranch),
                confirmedByUsername: l.confirmedByUsername ?? null,
              })),
            } as any,
          }),
        onCustomSend: async () => {
          await loadCustomerDetail(customerId);
        },
      });
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to prepare customer statement');
    } finally {
      setBusy(false);
    }
  };

  const handleChangeLimit = async () => {
    if (!selectedCustomer) return;
    const raw = await appDialog.prompt({
      title: `Credit Limit — ${selectedCustomer.companyName}`,
      message: 'Set a new credit limit, or leave blank for no limit.',
      label: 'Credit limit',
      defaultValue: selectedCustomer.creditLimit === null ? '' : String(selectedCustomer.creditLimit),
      inputType: 'number',
    });
    if (raw === null) return;
    const value = raw.trim();
    try {
      setBusy(true);
      const updated = await commercialApi.updateCustomer(selectedCustomer.id, {
        creditLimit: value === '' ? null : Number(value),
        creditOverrideReason: 'Credit limit revised in Customer Center',
      } as any);
      triggerShortcutNotice(
        (updated as any)?.approvalRequired
          ? (updated as any).message || 'Credit limit change requires approval.'
          : 'Credit limit updated'
      );
      await loadData();
      await loadCustomerDetail(selectedCustomer.id);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to change credit limit');
    } finally {
      setBusy(false);
    }
  };

  const handleStatusChange = async (status: 'active' | 'blocked') => {
    if (!selectedCustomer) return;
    try {
      setBusy(true);
      await commercialApi.updateCustomer(selectedCustomer.id, { customerStatus: status });
      triggerShortcutNotice(
        status === 'blocked'
          ? `${selectedCustomer.companyName} placed on credit hold`
          : `${selectedCustomer.companyName} released from credit hold`
      );
      await loadData();
      await loadCustomerDetail(selectedCustomer.id);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to change customer status');
    } finally {
      setBusy(false);
    }
  };

  const handleAllocate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCustomer || !allocation.paymentId || !allocation.invoiceId) return;
    const selectedPayment = unappliedPayments.find(p => String(p.paymentId) === String(allocation.paymentId));
    const selectedInvoice = customerInvoices.find(i => String(i.id) === String(allocation.invoiceId));
    const sourceBranchId = selectedPayment ? (selectedPayment.effectiveBranchId ?? selectedPayment.branchId ?? null) : null;
    const targetBranchId = selectedInvoice ? (selectedInvoice.branchId ?? null) : null;
    const isCrossBranch = customerBranches.length > 0 && (sourceBranchId ?? null) !== (targetBranchId ?? null);

    let confirmCrossBranch = false;
    if (isCrossBranch) {
      const srcLabel = selectedPayment?.effectiveBranchName || selectedPayment?.branchName || 'Head Office';
      const dstLabel = selectedInvoice?.branchName || 'Head Office';
      const ok = await appDialog.confirm({
        title: 'Confirm Cross-Branch Payment Allocation',
        message: `Receipt ${selectedPayment?.paymentNumber || ''} belongs to ${srcLabel}, while invoice ${selectedInvoice?.invoiceNumber || ''} is billed to ${dstLabel}. Confirm applying this payment to settle ${dstLabel}?`,
        confirmLabel: `Settle ${dstLabel}`,
      });
      if (!ok) return;
      confirmCrossBranch = true;
    }

    try {
      setBusy(true);
      let result: any;
      try {
        result = await commercialApi.applyUnappliedPayment(Number(allocation.paymentId), {
          invoiceId: Number(allocation.invoiceId),
          amount: allocation.amount || null,
          confirmCrossBranchAllocation: confirmCrossBranch,
        });
      } catch (err: any) {
        if (err?.code === 'CROSS_BRANCH_CONFIRMATION_REQUIRED' || String(err?.message || '').includes('Confirm')) {
          const ok = await appDialog.confirm({
            title: 'Confirm Cross-Branch Payment Allocation',
            message: err?.message || 'Confirm applying this receipt to settle another branch billing account?',
            confirmLabel: 'Confirm Settlement',
          });
          if (!ok) return;
          result = await commercialApi.applyUnappliedPayment(Number(allocation.paymentId), {
            invoiceId: Number(allocation.invoiceId),
            amount: allocation.amount || null,
            confirmCrossBranchAllocation: true,
          });
        } else {
          throw err;
        }
      }
      triggerShortcutNotice(`Applied ${formatCurrency(result.amount, currency)} to ${result.invoiceNumber}`);
      await loadData();
      await loadCustomerDetail(selectedCustomer.id);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to apply payment');
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewFx = async () => {
    try {
      setBusy(true);
      const preview = await commercialApi.previewFxRevaluation({
        asOfDate: fx.asOfDate || undefined,
        currencyCode: fx.currencyCode || undefined,
      });
      setFx(p => ({ ...p, preview }));
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to preview FX revaluation');
    } finally {
      setBusy(false);
    }
  };

  const handlePostFx = async () => {
    try {
      setBusy(true);
      const result = await commercialApi.postFxRevaluation({
        asOfDate: fx.asOfDate || undefined,
        currencyCode: fx.currencyCode || undefined,
      });
      triggerShortcutNotice(
        `FX revaluation posted: gain ${result.totalGain.toFixed(2)}, loss ${result.totalLoss.toFixed(2)}`
      );
      setFx(p => ({ ...p, preview: result }));
      const runs = await commercialApi.listFxRevaluationRuns();
      setFx(p => ({ ...p, runs }));
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to post FX revaluation');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenPreview = async (kind: DocumentPreviewKind, id: number) => {
    try {
      const raw = await documentsApi.getDocumentPreview(kind, id);
      openDocumentPreview(mapApiPreviewToModel(raw, currency));
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load document preview');
    }
  };

  const handleExportCsv = () => {
    if (!selectedCustomer) return;
    downloadSafeCsv(
      `${selectedCustomer.customerCode || 'customer'}-invoices.csv`,
      ['Doc #', 'Date', 'Due Date', 'Total', 'Paid', 'Balance Due', 'Status'],
      activeDetailInvoices.map(i => [
        i.invoiceNumber,
        i.invoiceDate,
        i.dueDate,
        i.total.toFixed(2),
        i.amountPaid.toFixed(2),
        i.balanceDue.toFixed(2),
        i.status,
      ])
    );
    triggerShortcutNotice(`Exported ${activeDetailInvoices.length} invoice records`);
  };

  const buildCustomerInvoiceActionContext = (
    inv: ApiInvoice,
    pendingId?: string | null
  ): ActionEligibilityContext<ApiInvoice> => ({
    authenticated,
    permissions,
    role: activeCompany?.role || null,
    companyId: activeCompany?.id ?? null,
    moduleKey: 'customers',
    entityType: inv.isSalesReceipt ? 'sales_receipt' : 'invoice',
    record: inv,
    recordStatus: inv.status,
    pendingActionIds: pendingId ? [pendingId] : [],
  });

  const buildCustomerInvoiceActionDefinitions = (
    inv: ApiInvoice
  ): AdvancedActionDefinition<ApiInvoice>[] => {
    const previewKind: DocumentPreviewKind = inv.isSalesReceipt ? 'sales_receipt' : 'invoice';
    return [
      {
        id: 'customer.invoice.workspace',
        label: 'View Invoice Page',
        icon: <Eye className="w-3.5 h-3.5 text-brand-600" />,
        group: 'view',
        groupLabel: 'Document',
        requiredPermission: 'invoices:read',
        execute: async () => {
          openInvoiceRecord({ invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, tab: 'invoices', mode: 'workspace' });
          setCurrentView('invoices');
        },
      },
      {
        id: 'customer.invoice.view',
        label: 'Preview & Print PDF',
        icon: <FileText className="w-3.5 h-3.5 text-slate-600" />,
        group: 'view',
        groupLabel: 'Document',
        requiredPermission: 'invoices:read',
        execute: async () => {
          await handleOpenPreview(previewKind, inv.id);
        },
      },
      {
        id: 'customer.invoice.statement',
        label: 'Generate Statement',
        icon: <FileText className="w-3.5 h-3.5 text-indigo-600" />,
        group: 'communication',
        groupLabel: 'Customer',
        requiredPermission: 'customers:read',
        execute: async () => {
          if (selectedCustomer) await handleOpenStatement(selectedCustomer.id);
        },
      },
      {
        id: 'customer.invoice.open-sales',
        label: 'Open Sales Center',
        icon: <ArrowUpRight className="w-3.5 h-3.5" />,
        group: 'process',
        groupLabel: 'Navigation',
        requiredPermission: 'invoices:read',
        execute: async () => {
          setCurrentView('invoices');
        },
      },
      {
        id: 'customer.invoice.copy-number',
        label: 'Copy Doc #',
        icon: <Copy className="w-3.5 h-3.5" />,
        group: 'admin',
        groupLabel: 'Other',
        requiredPermission: 'invoices:read',
        execute: async () => {
          await navigator.clipboard?.writeText(inv.invoiceNumber);
          triggerShortcutNotice(`Copied ${inv.invoiceNumber}`);
        },
      },
    ];
  };

  const renderCustomerInvoiceActions = (inv: ApiInvoice) => {
    const defs = buildCustomerInvoiceActionDefinitions(inv);
    const ctx = buildCustomerInvoiceActionContext(inv, null);
    const resolved = resolveActions(defs, ctx);
    if (resolved.length === 0) return null;
    return (
      <AdvancedActionsMenu<ApiInvoice>
        label={`Actions for ${inv.invoiceNumber}`}
        actions={resolved}
        executionContext={ctx}
        idempotencyRecordKey={inv.id}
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

  const handleCreatePermit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCustomer) return;
    try {
      await commercialApi.createResellerPermit({
        customerId: selectedCustomer.id,
        permitNumber: newPermit.permitNumber,
        jurisdiction: newPermit.jurisdiction,
        expiresAt: newPermit.expiresAt || undefined,
        notes: newPermit.notes,
      });
      setShowAddPermit(false);
      setNewPermit({ permitNumber: '', jurisdiction: 'ZM', expiresAt: '', notes: '' });
      await loadData();
      triggerShortcutNotice('Reseller/Tax Exemption Permit saved');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to add permit');
    }
  };

  async function saveCustomerEdit(e?: React.FormEvent) {
    e?.preventDefault();
    if (!selectedCustomer) return;
    const trimmedCompany = editForm.companyName.trim();
    const trimmedName = editForm.name.trim();
    if (!trimmedCompany && !trimmedName) {
      setErrorMsg('Customer name cannot be empty');
      return;
    }
    const resolvedCompanyName = trimmedCompany || trimmedName;
    const resolvedContactName = trimmedName || resolvedCompanyName;
    setBusy(true);
    setErrorMsg(null);
    try {
      const selectedSeg = customerSegments.find(s => String(s.id) === editForm.customerSegmentId) || null;
      const isSchoolCustomer =
        (selectedSeg?.code || selectedCustomer.customerType || '').toLowerCase() === 'school';
      if (isSchoolCustomer && (!editForm.districtId || !editForm.zoneId)) {
        setErrorMsg('District and Zone are both required for school customer records.');
        setBusy(false);
        return;
      }
      await commercialApi.updateCustomer(selectedCustomer.id, {
        companyName: resolvedCompanyName,
        name: resolvedContactName,
        email: editForm.email || undefined,
        phone: editForm.phone || undefined,
        billingAddress: editForm.billingAddress || undefined,
        shippingAddress: editForm.shippingAddress || undefined,
        creditLimit: editForm.creditLimit ? Number(editForm.creditLimit) : undefined,
        dateJoined: editForm.dateJoined || undefined,
        customerSegmentId: editForm.customerSegmentId ? Number(editForm.customerSegmentId) : null,
        customerType: selectedSeg?.code || undefined,
        priceListId: editForm.priceListId ? Number(editForm.priceListId) : null,
        districtId: editForm.districtId ? Number(editForm.districtId) : null,
        zoneId: editForm.zoneId ? Number(editForm.zoneId) : null,
      });
      setEditingCust(false);
      triggerShortcutNotice('Customer details updated');
      await loadData();
      await loadCustomerDetail(selectedCustomer.id);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to update customer');
    } finally {
      setBusy(false);
    }
  }

  const startEditingCustomer = () => {
    if (!selectedCustomer) return;
    setEditForm({
      companyName: selectedCustomer.companyName || selectedCustomer.name || '',
      name: selectedCustomer.name || selectedCustomer.companyName || '',
      email: selectedCustomer.email || '',
      phone: selectedCustomer.phone || '',
      billingAddress: selectedCustomer.billingAddress || '',
      shippingAddress: selectedCustomer.shippingAddress || '',
      creditLimit: selectedCustomer.creditLimit !== null ? String(selectedCustomer.creditLimit) : '',
      dateJoined: selectedCustomer.dateJoined || '',
      customerSegmentId: selectedCustomer.customerSegmentId ? String(selectedCustomer.customerSegmentId) : '',
      priceListId: selectedCustomer.priceListId ? String(selectedCustomer.priceListId) : '',
      districtId: selectedCustomer.districtId ? String(selectedCustomer.districtId) : '',
      zoneId: selectedCustomer.zoneId ? String(selectedCustomer.zoneId) : '',
    });
    setEditingCust(true);
    setActionsMenuOpen(false);
  };

  const hoveredStats = hoveredCustomer
    ? invoiceCountsByCustomer.get(hoveredCustomer.id) || { total: 0, open: 0, overdue: 0 }
    : null;

  /* =========================================================================
     VIEW 1: CUSTOMER DIRECTORY LIST + HOVER CARD
     ========================================================================= */
  if (viewMode === 'list' || !selectedCustomer) {
    return (
      <PageShell>
        <PageHeader
          title="Customer Center"
          subtitle="Select a customer row to view their full account profile, invoices, addresses, statements, and files."
          icon={loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Users className="h-4 w-4" />}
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
                <Button variant="primary" size="sm" onClick={() => setIsNewCustomerOpen(true)}>
                  <Plus className="h-3.5 w-3.5" />
                  Add Customer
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

        <div className="surface overflow-hidden">
          <div className="register-toolbar register-toolbar-nowrap justify-between gap-3">
            <Tabs<ListFilter>
              ariaLabel="Filter customers"
              value={listFilter}
              onChange={setListFilter}
              tabs={[
                { id: 'all', label: 'All Customers', badge: customers.length },
                { id: 'active', label: 'Active', badge: activeCount },
                {
                  id: 'balance',
                  label: 'With Balance',
                  badge: customers.filter(c => c.balance > 0).length,
                },
                { id: 'hold', label: 'Hold / Inactive', badge: holdCount },
              ]}
            />
            <div className="flex w-full min-w-0 flex-wrap items-center gap-2 min-[900px]:w-auto min-[900px]:flex-nowrap">
              <div className="w-full min-[600px]:w-44 min-w-0">
                <select
                  aria-label="Sort customers"
                  value={customerSort}
                  onChange={e => setCustomerSort(e.target.value as typeof customerSort)}
                  className="app-input"
                >
                  <option value="default">Default Order</option>
                  <option value="name_asc">Company (A–Z)</option>
                  <option value="balance_desc">Balance Due (High–Low)</option>
                  <option value="balance_asc">Balance Due (Low–High)</option>
                  <option value="code_asc">Code (A–Z)</option>
                </select>
              </div>
              <div className="relative w-full min-[600px]:w-72 min-w-0">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Search customer, code, email or phone..."
                  className="app-input pl-8"
                />
              </div>
            </div>
          </div>

          <ContentReveal
            loading={loading && customers.length === 0}
            fallback={<LoadingState label="Loading customer directory…" />}
            revealKey={`${listFilter}-${isMobileView ? 'mobile' : 'table'}`}
          >
          {filteredCustomers.length === 0 ? (
            <EmptyState
              title="No matching customers"
              description={
                customers.length === 0
                  ? 'Add your first customer to begin tracking invoices, credit limits, and statements.'
                  : 'Try adjusting your search or status filter.'
              }
              icon={<Users className="h-5 w-5" />}
              action={
                canWrite && customers.length === 0 ? (
                  <Button variant="primary" size="sm" onClick={() => setIsNewCustomerOpen(true)}>
                    <Plus className="h-3.5 w-3.5" />
                    Add Customer
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
              {isMobileView ? (
                <div className="compact-txn-list p-3">
                  {pagedCustomers.map(cust => {
                    const stats = invoiceCountsByCustomer.get(cust.id);
                    const statusLower = (cust.customerStatus || '').toLowerCase();
                    const invoiceTotal = stats?.total ?? 0;
                    return (
                      <CompactEntityCard
                        key={cust.id}
                        recordId={`customer-${cust.id}`}
                        onClick={() => openCustomerProfile(cust.id)}
                        muted={statusLower === 'blocked'}
                        title={cust.companyName}
                        subtitle={`${cust.customerCode}${cust.name && cust.name !== cust.companyName ? ` · ${cust.name}` : ''}`}
                        badge={
                          statusLower && statusLower !== 'active' ? (
                            <CompactStatusPill tone={statusLower === 'blocked' ? 'danger' : 'neutral'}>
                              {cust.customerStatus}
                            </CompactStatusPill>
                          ) : undefined
                        }
                        currencyTag={cust.currencyCode && cust.currencyCode !== currency ? cust.currencyCode : null}
                        amount={formatCurrency(cust.balance, cust.currencyCode || currency)}
                        amountTone={cust.balance > 0 ? 'open' : 'paid'}
                        meta={
                          <CompactTxnMeta
                            items={[
                              `${invoiceTotal} invoice${invoiceTotal === 1 ? '' : 's'}`,
                              stats && stats.overdue > 0 ? `${stats.overdue} overdue` : null,
                              cust.terms || 'Net 30',
                            ]}
                          />
                        }
                        actions={
                          <CompactEntityContactActions
                            phone={cust.phone}
                            email={cust.email}
                            name={cust.companyName}
                          />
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
                        <th>Code</th>
                        <th>Customer / Company</th>
                        <th className="hidden min-[900px]:table-cell">Primary Contact</th>
                        <th>Email &amp; Phone</th>
                        <th className="hidden min-[900px]:table-cell">Terms</th>
                        <th>Status</th>
                        <th className="numeric-cell">Balance Due</th>
                        <th className="text-right">Profile</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pagedCustomers.map(cust => {
                        const stats = invoiceCountsByCustomer.get(cust.id);
                        return (
                          <tr
                            key={cust.id}
                            tabIndex={0}
                            onClick={() => openCustomerProfile(cust.id)}
                            onMouseEnter={e =>
                              handleRowHoverStart(cust, e.currentTarget, e.clientX, e.clientY)
                            }
                            onMouseMove={handleRowHoverMove}
                            onMouseLeave={handleRowHoverEnd}
                            onFocus={e => handleRowHoverStart(cust, e.currentTarget)}
                            onBlur={handleRowHoverEnd}
                            onKeyDown={e => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                openCustomerProfile(cust.id);
                              }
                            }}
                            className="cursor-pointer focus:outline-none focus-visible:bg-slate-50 dark:focus-visible:bg-white/[0.04]"
                          >
                            <td className="font-mono font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {cust.customerCode}
                            </td>
                            <td>
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-2xs font-bold text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
                                  {initialsFor(cust.companyName)}
                                </span>
                                <div className="min-w-0">
                                  <div className="font-semibold text-slate-900 dark:text-white truncate">
                                    {cust.companyName}
                                  </div>
                                  {stats && stats.total > 0 && (
                                    <div className="text-2xs text-slate-500 dark:text-slate-400">
                                      {stats.total} invoice{stats.total === 1 ? '' : 's'}
                                      {stats.overdue > 0 ? ` · ${stats.overdue} overdue` : ''}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="hidden min-[900px]:table-cell text-slate-700 dark:text-slate-200">{cust.name || '—'}</td>
                            <td>
                              <div className="text-xs text-slate-700 dark:text-slate-300 truncate max-w-[210px]">
                                {cust.email || '—'}
                              </div>
                              {cust.phone && (
                                <div className="text-2xs font-mono text-slate-500 dark:text-slate-400">
                                  {cust.phone}
                                </div>
                              )}
                            </td>
                            <td className="hidden min-[900px]:table-cell font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {cust.terms || 'Net 30'}
                            </td>
                            <td>
                              <StatusBadge tone={customerStatusTone(cust.customerStatus)}>
                                {cust.customerStatus}
                              </StatusBadge>
                            </td>
                            <td
                              className={`px-4 py-3 numeric-cell font-mono font-bold ${
                                cust.balance > 0
                                  ? 'text-brand-700 dark:text-brand-300'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {formatCurrency(cust.balance, cust.currencyCode || currency)}
                            </td>
                            <td className="text-right">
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
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 py-3 text-caption text-slate-600 dark:border-white/[0.08] dark:text-slate-300">
                  <span>
                    Page <strong className="text-slate-900 dark:text-white">{listPage}</strong> of{' '}
                    {totalListPages} · {filteredCustomers.length} customers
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
          </ContentReveal>
        </div>

        {/* Hover Quick-Detail Card (portaled to body so position: fixed always anchors to viewport cursor) */}
        {hoveredCustomer && typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={hoverCardRef}
              role="tooltip"
              style={{ position: 'fixed', top: hoverPos.top, left: hoverPos.left }}
              className="pointer-events-none fixed z-50 w-[348px] max-w-[calc(100vw-20px)] rounded-xl border border-slate-200 bg-white/95 p-4 space-y-3 shadow-xl backdrop-blur-md dark:border-white/15 dark:bg-slate-900/95"
            >
              <div className="flex items-start justify-between gap-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-600 text-xs font-bold text-white">
                    {initialsFor(hoveredCustomer.companyName)}
                  </span>
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-slate-900 dark:text-white truncate">
                      {hoveredCustomer.companyName}
                    </div>
                    <div className="text-2xs font-mono text-slate-500 dark:text-slate-400">
                      {hoveredCustomer.customerCode} · {hoveredCustomer.name}
                    </div>
                  </div>
                </div>
                <StatusBadge tone={customerStatusTone(hoveredCustomer.customerStatus)}>
                  {hoveredCustomer.customerStatus}
                </StatusBadge>
              </div>

              <div className="grid grid-cols-2 gap-x-3 gap-y-2 border-y border-slate-100 py-2.5 text-2xs dark:border-white/[0.08]">
                <div>
                  <div className="text-slate-400 font-semibold">Email</div>
                  <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                    {hoveredCustomer.email || 'None on file'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400 font-semibold">Phone</div>
                  <div className="font-mono font-medium text-slate-800 dark:text-slate-200 truncate">
                    {hoveredCustomer.phone || 'None on file'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400 font-semibold">Terms &amp; Limit</div>
                  <div className="font-mono font-medium text-slate-800 dark:text-slate-200">
                    {hoveredCustomer.terms}
                    {hoveredCustomer.creditLimit !== null
                      ? ` · ${formatCurrency(hoveredCustomer.creditLimit, hoveredCustomer.currencyCode || currency)}`
                      : ''}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400 font-semibold">Tax / Exemption</div>
                  <div className="font-medium text-slate-800 dark:text-slate-200 truncate">
                    {hoveredCustomer.isTaxExempt
                      ? hoveredCustomer.taxExemptionValid
                        ? 'Tax Exempt'
                        : 'Permit Expired'
                      : hoveredCustomer.taxRegistrationNumber || 'Standard'}
                  </div>
                </div>
                {hoveredCustomer.billingAddress && (
                  <div className="col-span-2">
                    <div className="text-slate-400 font-semibold">Billing Address</div>
                    <div className="text-slate-700 dark:text-slate-300 truncate">
                      {hoveredCustomer.billingAddress}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between text-2xs">
                <div className="text-slate-500 dark:text-slate-400">
                  <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                    {hoveredStats?.total ?? 0}
                  </span>{' '}
                  invoices ({hoveredStats?.open ?? 0} open)
                </div>
                <div className="font-mono font-bold text-brand-700 dark:text-brand-300 tabular-nums">
                  Bal: {formatCurrency(hoveredCustomer.balance, hoveredCustomer.currencyCode || currency)}
                </div>
              </div>
            </div>,
            document.body
          )}
        <ExcelImportModal
          open={importExcelOpen}
          onClose={() => setImportExcelOpen(false)}
          entity="customers"
          onImported={loadData}
        />
      </PageShell>
    );
  }

  /* =========================================================================
     VIEW 2: SELECTED CUSTOMER FULL PAGE (MATCHING REFERENCE SCREENSHOT)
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
              setEditingCust(false);
              setViewMode('list');
            }}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Customer List
          </Button>
          <div className="min-w-0">
            <h1 className="page-title truncate">{selectedCustomer.companyName}</h1>
            <nav aria-label="Breadcrumb" className="mt-0.5 flex items-center gap-1.5 text-2xs text-slate-500 dark:text-slate-400">
              <span>Sales</span>
              <span aria-hidden="true">›</span>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className="hover:text-brand-600 dark:hover:text-brand-300 transition-colors"
              >
                Customers
              </button>
              <span aria-hidden="true">›</span>
              <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                {selectedCustomer.companyName}
              </span>
            </nav>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => handleOpenStatement(selectedCustomer.id)}>
            <FileText className="h-3.5 w-3.5 text-brand-600 dark:text-brand-400" />
            Customer Statement
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setCurrentView('invoices')}>
            <ArrowUpRight className="h-3.5 w-3.5" />
            New Invoice
          </Button>
          {canWrite && (
            <Button variant="primary" size="sm" onClick={() => setIsNewCustomerOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              Add Customer
            </Button>
          )}
        </div>
      </div>

      {errorMsg && (
        <InlineAlert tone="error" onDismiss={() => setErrorMsg(null)}>
          {errorMsg}
        </InlineAlert>
      )}

      {/* Main 2-Column Layout matching Reference Design */}
      <div className="grid grid-cols-1 min-[900px]:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN: Customer Information + Addresses + Files */}
        <aside className="min-[900px]:col-span-4 space-y-4">
          <div className="surface overflow-visible">
            <div className="surface-header">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-brand-600 dark:text-brand-400" />
                <h2 className="section-title">Customer Information</h2>
              </div>
              {canWrite && (
                <button
                  type="button"
                  onClick={() => (editingCust ? setEditingCust(false) : startEditingCustomer())}
                  aria-label="Edit customer information"
                  title="Edit customer details"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="p-4 space-y-4">
              {/* Actions Dropdown Trigger */}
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
                        onClick={startEditingCustomer}
                        className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                      >
                        <Pencil className="h-3.5 w-3.5 text-slate-400" />
                        Edit Customer Details
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setActionsMenuOpen(false);
                        setCurrentView('invoices');
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                    >
                      <Plus className="h-3.5 w-3.5 text-brand-600" />
                      Create New Invoice
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActionsMenuOpen(false);
                        void handleOpenStatement(selectedCustomer.id);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                    >
                      <FileText className="h-3.5 w-3.5 text-slate-400" />
                      Generate Statement
                    </button>
                    {canSendStatements && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setActionsMenuOpen(false);
                          void handleEmailStatement(selectedCustomer.id);
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                      >
                        <Mail className="h-3.5 w-3.5 text-brand-600" />
                        Email Statement
                      </button>
                    )}
                    {canWrite && (
                      <button
                        type="button"
                        onClick={() => {
                          setActionsMenuOpen(false);
                          setShowAddPermit(true);
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                      >
                        <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                        Add Tax Exemption Permit
                      </button>
                    )}
                    {canChangeCredit && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setActionsMenuOpen(false);
                          void handleChangeLimit();
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                      >
                        <Clock className="h-3.5 w-3.5 text-amber-600" />
                        Change Credit Limit
                      </button>
                    )}
                    {canWrite && selectedCustomer.customerStatus !== 'inactive' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setActionsMenuOpen(false);
                          void handleStatusChange(
                            selectedCustomer.customerStatus === 'blocked' ? 'active' : 'blocked'
                          );
                        }}
                        className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left font-semibold disabled:opacity-50 ${
                          selectedCustomer.customerStatus === 'blocked'
                            ? 'text-emerald-700 hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-emerald-500/10'
                            : 'text-rose-700 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-500/10'
                        }`}
                      >
                        <ShieldCheck className="h-3.5 w-3.5" />
                        {selectedCustomer.customerStatus === 'blocked'
                          ? 'Release Credit Hold'
                          : 'Place on Credit Hold'}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Customer Identity Header */}
              <div className="flex items-start justify-between gap-2.5 pt-1">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-600 text-sm font-bold text-white">
                    {initialsFor(selectedCustomer.companyName)}
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-slate-900 dark:text-white truncate">
                      {selectedCustomer.companyName}
                    </div>
                    <div className="text-2xs text-slate-500 dark:text-slate-400 truncate">
                      {selectedCustomer.customerCode} · {selectedCustomer.name || 'Company'}
                    </div>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1 shrink-0">
                  <StatusBadge tone={customerStatusTone(selectedCustomer.customerStatus)}>
                    {selectedCustomer.customerStatus}
                  </StatusBadge>
                  {selectedCustomer.isTaxExempt && (
                    <StatusBadge tone={selectedCustomer.taxExemptionValid ? 'success' : 'danger'}>
                      {selectedCustomer.taxExemptionValid ? 'Tax Exempt' : 'Permit Expired'}
                    </StatusBadge>
                  )}
                </div>
              </div>

              {/* Inline Edit Drawer */}
              {editingCust && (
                <form
                  onSubmit={saveCustomerEdit}
                  className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-white/[0.03]"
                >
                  <FormField label="Customer / Company Name" required>
                    <input
                      className="app-input"
                      required
                      value={editForm.companyName}
                      onChange={e => {
                        const nextCompany = e.target.value;
                        setEditForm(f => ({
                          ...f,
                          companyName: nextCompany,
                          name: f.name === f.companyName ? nextCompany : f.name,
                        }));
                      }}
                    />
                  </FormField>
                  <FormField label="Primary Contact Name">
                    <input
                      className="app-input"
                      value={editForm.name}
                      onChange={e => setEditForm(f => ({ ...f, name: e.target.value }))}
                    />
                  </FormField>
                  <FormField label="Email">
                    <input
                      type="email"
                      className="app-input"
                      value={editForm.email}
                      onChange={e => setEditForm(f => ({ ...f, email: e.target.value }))}
                    />
                  </FormField>
                  <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
                    <FormField label="Phone">
                      <input
                        className="app-input font-mono"
                        value={editForm.phone}
                        onChange={e => setEditForm(f => ({ ...f, phone: e.target.value }))}
                      />
                    </FormField>
                    <FormField label="Credit Limit">
                      <input
                        type="number"
                        className="app-input font-mono"
                        value={editForm.creditLimit}
                        onChange={e => setEditForm(f => ({ ...f, creditLimit: e.target.value }))}
                      />
                    </FormField>
                  </div>
                  <FormField label="Date Joined">
                    <input
                      type="date"
                      className="app-input font-mono"
                      value={editForm.dateJoined}
                      onChange={e => setEditForm(f => ({ ...f, dateJoined: e.target.value }))}
                    />
                  </FormField>
                  <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
                    <FormField label="Customer Segment">
                      <select
                        className="app-input"
                        value={editForm.customerSegmentId}
                        onChange={e => {
                          const nextId = e.target.value;
                          const matchedPl = priceLists.find(pl => String(pl.segmentId) === nextId);
                          setEditForm(f => ({
                            ...f,
                            customerSegmentId: nextId,
                            priceListId: matchedPl ? String(matchedPl.id) : f.priceListId,
                          }));
                        }}
                      >
                        <option value="">Select segment…</option>
                        {customerSegments.map(seg => (
                          <option key={seg.id} value={seg.id}>
                            {seg.name}
                          </option>
                        ))}
                      </select>
                    </FormField>
                    <FormField label="Price List">
                      <select
                        className="app-input"
                        value={editForm.priceListId}
                        onChange={e => setEditForm(f => ({ ...f, priceListId: e.target.value }))}
                      >
                        <option value="">Auto (match segment)</option>
                        {priceLists.map(pl => (
                          <option key={pl.id} value={pl.id}>
                            {pl.name}
                          </option>
                        ))}
                      </select>
                    </FormField>
                  </div>
                  {(
                    (customerSegments.find(s => String(s.id) === editForm.customerSegmentId)?.code ||
                      selectedCustomer.customerType ||
                      ''
                    ).toLowerCase() === 'school'
                  ) && (
                    <div className="space-y-2">
                      <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2">
                        <FormField label="District *">
                          <select
                            className="app-input"
                            value={editForm.districtId}
                            onChange={e => {
                              const nextDist = e.target.value;
                              setEditForm(f => ({
                                ...f,
                                districtId: nextDist,
                                zoneId: schoolZones.some(
                                  z => String(z.id) === f.zoneId && String(z.districtId) === nextDist
                                )
                                  ? f.zoneId
                                  : '',
                              }));
                            }}
                            required
                          >
                            <option value="">Select district…</option>
                            {schoolDistricts.map(d => (
                              <option key={d.id} value={d.id}>
                                {d.name}
                              </option>
                            ))}
                          </select>
                        </FormField>
                        <FormField label="Zone *">
                          <select
                            className="app-input"
                            value={editForm.zoneId}
                            disabled={!editForm.districtId}
                            onChange={e => setEditForm(f => ({ ...f, zoneId: e.target.value }))}
                            required
                          >
                            <option value="">
                              {editForm.districtId ? 'Select zone…' : 'Select district first'}
                            </option>
                            {schoolZones
                              .filter(z => String(z.districtId) === editForm.districtId)
                              .map(z => (
                                <option key={z.id} value={z.id}>
                                  {z.name}
                                </option>
                              ))}
                          </select>
                        </FormField>
                      </div>
                      {canWrite && (
                        <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
                          <SchoolLocationQuickAdd
                            mode="district"
                            districts={schoolDistricts}
                            canWrite={canWrite}
                            onDistrictCreated={created => {
                              setSchoolDistricts(prev =>
                                prev.some(d => d.id === created.id)
                                  ? prev
                                  : [...prev, created].sort((a, b) => a.name.localeCompare(b.name))
                              );
                              setEditForm(f => ({ ...f, districtId: String(created.id), zoneId: '' }));
                              triggerShortcutNotice(`District "${created.name}" added`);
                            }}
                            onError={msg => setErrorMsg(msg)}
                          />
                          <SchoolLocationQuickAdd
                            mode="zone"
                            selectedDistrictId={editForm.districtId}
                            districts={schoolDistricts}
                            canWrite={canWrite}
                            onZoneCreated={created => {
                              setSchoolZones(prev =>
                                prev.some(z => z.id === created.id)
                                  ? prev
                                  : [...prev, created].sort((a, b) => a.name.localeCompare(b.name))
                              );
                              setEditForm(f => ({
                                ...f,
                                districtId: String(created.districtId),
                                zoneId: String(created.id),
                              }));
                              triggerShortcutNotice(`Zone "${created.name}" added`);
                            }}
                            onError={msg => setErrorMsg(msg)}
                          />
                        </div>
                      )}
                    </div>
                  )}
                  <FormField label="Billing Address">
                    <input
                      className="app-input"
                      value={editForm.billingAddress}
                      onChange={e => setEditForm(f => ({ ...f, billingAddress: e.target.value }))}
                    />
                  </FormField>
                  <FormField label="Shipping Address">
                    <input
                      className="app-input"
                      value={editForm.shippingAddress}
                      onChange={e => setEditForm(f => ({ ...f, shippingAddress: e.target.value }))}
                    />
                  </FormField>
                  <div className="flex justify-end gap-2 pt-1">
                    <Button variant="secondary" size="sm" onClick={() => setEditingCust(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" variant="primary" size="sm" loading={busy}>
                      Save
                    </Button>
                  </div>
                </form>
              )}

              {/* Structured Key-Value Grid matching screenshot */}
              <div className="grid grid-cols-2 gap-x-3 gap-y-3 border-t border-slate-200 pt-3.5 text-xs dark:border-white/[0.08]">
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <User className="h-3 w-3 shrink-0" /> Primary Contact
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {selectedCustomer.name || '—'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <Mail className="h-3 w-3 shrink-0" /> Email
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-200 truncate" title={selectedCustomer.email}>
                    {selectedCustomer.email || 'None on file'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <Hash className="h-3 w-3 shrink-0" /> Tax Number
                  </div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {selectedCustomer.taxRegistrationNumber || 'None on file'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <Clock className="h-3 w-3 shrink-0" /> Payment Terms
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-200">
                    {selectedCustomer.terms || 'Net 30'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <ShieldCheck className="h-3 w-3 shrink-0" /> Credit Limit
                  </div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-800 dark:text-slate-200 tabular-nums">
                    {selectedCustomer.creditLimit !== null
                      ? formatCurrency(selectedCustomer.creditLimit, custCurrency)
                      : 'No limit'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <Phone className="h-3 w-3 shrink-0" /> Phone Number
                  </div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {selectedCustomer.phone || 'None on file'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <Clock className="h-3 w-3 shrink-0" /> Date Joined
                  </div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {selectedCustomer.dateJoined || '—'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <Users className="h-3 w-3 shrink-0" /> Segment
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {selectedCustomer.customerSegmentName ||
                      customerSegments.find(s => s.code === selectedCustomer.customerType)?.name ||
                      selectedCustomer.customerType ||
                      '—'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                    <Hash className="h-3 w-3 shrink-0" /> Price List
                  </div>
                  <div className="mt-0.5 font-semibold text-brand-700 dark:text-brand-300 truncate">
                    {selectedCustomer.priceListName ||
                      priceLists.find(pl => pl.id === selectedCustomer.priceListId)?.name ||
                      'Default'}
                  </div>
                </div>
                {(selectedCustomer.customerType || '').toLowerCase() === 'school' && (
                  <div className="min-w-0">
                    <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                      <MapPin className="h-3 w-3 shrink-0" /> District / Zone
                    </div>
                    {selectedCustomer.districtName && selectedCustomer.zoneName ? (
                      <div className="mt-0.5 font-semibold text-slate-800 dark:text-slate-200 truncate">
                        {selectedCustomer.districtName} / {selectedCustomer.zoneName}
                      </div>
                    ) : (
                      <div className="mt-0.5 inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                        Location incomplete
                      </div>
                    )}
                  </div>
                )}
                {selectedCustomer.referredByName && (
                  <div className="min-w-0">
                    <div className="flex items-center gap-1 text-2xs font-medium text-slate-400">
                      <Users className="h-3 w-3 shrink-0" /> Referred By
                    </div>
                    <div className="mt-0.5 font-semibold text-brand-700 dark:text-brand-300 truncate">
                      {selectedCustomer.referredByName}
                    </div>
                  </div>
                )}
              </div>

              {/* Address Section (Billing + Shipping Highlight Cards) */}
              <div className="space-y-2.5 border-t border-slate-200 pt-3.5 dark:border-white/[0.08]">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                    <MapPin className="h-3.5 w-3.5 text-brand-600 dark:text-brand-400" />
                    Address
                  </span>
                  <button
                    type="button"
                    onClick={() => setDetailTab('contacts_branches')}
                    title="Manage addresses & branches"
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:text-slate-400 dark:hover:bg-white/10"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white text-slate-500 border border-slate-200 dark:bg-slate-800 dark:border-white/10 dark:text-slate-300">
                      <MapPin className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0 text-xs">
                      <div className="font-semibold text-slate-900 dark:text-white">Billing Address</div>
                      <p className="mt-0.5 text-2xs leading-relaxed text-slate-600 dark:text-slate-400">
                        {billingBranch?.address || selectedCustomer.billingAddress || 'No billing address on file'}
                      </p>
                      {(billingBranch?.phone || selectedCustomer.phone) && (
                        <div className="mt-1 font-mono text-2xs text-slate-500 dark:text-slate-400">
                          {billingBranch?.phone || selectedCustomer.phone}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-brand-300 bg-brand-50/50 p-3 dark:border-brand-500/35 dark:bg-brand-500/10">
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white text-brand-700 border border-brand-200 dark:bg-slate-800 dark:border-brand-500/30 dark:text-brand-300">
                      <Truck className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0 text-xs">
                      <div className="font-semibold text-slate-900 dark:text-white">Shipping Address</div>
                      <p className="mt-0.5 text-2xs leading-relaxed text-slate-600 dark:text-slate-300">
                        {shippingBranch?.address ||
                          selectedCustomer.shippingAddress ||
                          selectedCustomer.billingAddress ||
                          'Same as billing address'}
                      </p>
                      {(shippingBranch?.phone || selectedCustomer.phone) && (
                        <div className="mt-1 font-mono text-2xs text-slate-500 dark:text-slate-400">
                          {shippingBranch?.phone || selectedCustomer.phone}
                        </div>
                      )}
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
                      title="Attach file to customer"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:text-slate-400 dark:hover:bg-white/10"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                {customerAttachments.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-200 p-3 text-center text-2xs text-slate-500 dark:border-white/10 dark:text-slate-400">
                    No files attached to this customer yet.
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
                    {customerAttachments.map(att => (
                      <div
                        key={att.attachmentId}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-2.5 py-2 text-xs dark:border-white/[0.08]"
                      >
                        <button
                          type="button"
                          onClick={() => void handleOpenPreview('attachment', att.attachmentId)}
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

        {/* RIGHT COLUMN: Invoices Segmented Summary + Ledger Tabs & Table */}
        <div className="min-[900px]:col-span-8 space-y-4">
          {/* Top Invoices Summary Card with Segmented Bar */}
          <div className="surface p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="section-title">Invoices</h2>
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
                Available Credit:{' '}
                <strong className="font-mono text-slate-900 dark:text-white tabular-nums">
                  {creditProfile
                    ? creditProfile.availableCredit === null
                      ? 'No limit'
                      : formatCurrency(creditProfile.availableCredit, custCurrency)
                    : '—'}
                </strong>
              </span>
            </div>

            <div className="flex flex-wrap items-baseline justify-between gap-3 text-xs">
              <div className="text-slate-600 dark:text-slate-300">
                Total invoice value:{' '}
                <strong className="font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                  {formatCurrency(invoiceBreakdown.totalValue, custCurrency)}
                </strong>
                <span className="ml-2 text-2xs text-slate-500">
                  {customerInvoices.length} Invoice{customerInvoices.length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="text-slate-600 dark:text-slate-300">
                Total net exposure:{' '}
                <strong className="font-mono text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                  {formatCurrency(creditProfile?.exposure ?? selectedCustomer.balance, custCurrency)}
                </strong>
              </div>
            </div>

            {/* Segmented Bar (Paid / Due / Overdue) */}
            <div
              className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.06] gap-0.5"
              role="img"
              aria-label={`Paid ${invoiceBreakdown.paidPct.toFixed(0)}%, Due ${invoiceBreakdown.duePct.toFixed(0)}%, Overdue ${invoiceBreakdown.overduePct.toFixed(0)}%`}
            >
              {invoiceBreakdown.paidValue > 0 && (
                <div
                  className="h-full bg-emerald-500 rounded-l-full transition-all"
                  style={{ width: `${Math.max(3, invoiceBreakdown.paidPct)}%` }}
                />
              )}
              {invoiceBreakdown.dueValue > 0 && (
                <div
                  className="h-full bg-amber-400 transition-all"
                  style={{ width: `${Math.max(3, invoiceBreakdown.duePct)}%` }}
                />
              )}
              {invoiceBreakdown.overdueValue > 0 && (
                <div
                  className="h-full bg-rose-500 rounded-r-full transition-all"
                  style={{ width: `${Math.max(3, invoiceBreakdown.overduePct)}%` }}
                />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 shrink-0" aria-hidden="true" />
                <span className="font-semibold text-slate-800 dark:text-slate-200">Paid</span>
                <span className="text-2xs text-slate-500">{invoiceBreakdown.paidCount} Invoices</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                  {formatCurrency(invoiceBreakdown.paidValue, custCurrency)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-amber-400 shrink-0" aria-hidden="true" />
                <span className="font-semibold text-slate-800 dark:text-slate-200">Due</span>
                <span className="text-2xs text-slate-500">{invoiceBreakdown.dueCount} Invoices</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                  {formatCurrency(invoiceBreakdown.dueValue, custCurrency)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full bg-rose-500 shrink-0" aria-hidden="true" />
                <span className="font-semibold text-slate-800 dark:text-slate-200">Overdue</span>
                <span className="text-2xs text-slate-500">{invoiceBreakdown.overdueCount} Invoices</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                  {formatCurrency(invoiceBreakdown.overdueValue, custCurrency)}
                </span>
              </div>
            </div>

            {creditProfile && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 border-t border-slate-200 pt-3.5 text-xs dark:border-white/[0.08]">
                <div>
                  <div className="text-2xs font-semibold text-slate-400">Open Invoice Balance</div>
                  <div className="mt-0.5 font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                    {formatCurrency(creditProfile.openInvoiceBalance, custCurrency)}
                  </div>
                </div>
                <div>
                  <div className="text-2xs font-semibold text-slate-400">Unapplied Cash</div>
                  <div className="mt-0.5 font-mono font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                    {formatCurrency(creditProfile.unappliedReceipts, custCurrency)}
                  </div>
                </div>
                <div>
                  <div className="text-2xs font-semibold text-slate-400">Credit Memos</div>
                  <div className="mt-0.5 font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                    {formatCurrency(creditProfile.unappliedCreditMemos, custCurrency)}
                  </div>
                </div>
                <div>
                  <div className="text-2xs font-semibold text-slate-400">Currency &amp; Terms</div>
                  <div className="mt-0.5 font-mono font-bold text-slate-900 dark:text-white">
                    {custCurrency} · {selectedCustomer.terms}
                  </div>
                </div>
              </div>
            )}

          </div>

          {canReadTransportReserve && customerTransportReserve && (
            <div
              data-testid="customer-transport-reserve-summary"
              className="surface p-4 flex flex-wrap items-center justify-between gap-4 border-l-4 border-l-indigo-500 dark:border-l-indigo-400"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                    <Truck className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Accumulated Transport Reserve Contributions
                  </h2>
                  <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-indigo-700 border border-indigo-200/70 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/30">
                    Internal Only
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {customerTransportReserve.contributingInvoiceCount} contributing invoice
                  {customerTransportReserve.contributingInvoiceCount === 1 ? '' : 's'}
                  {` · Gross ${formatCurrency(customerTransportReserve.grossContributions, customerTransportReserve.currency)}`}
                  {customerTransportReserve.reversals > 0
                    ? ` · Reversals -${formatCurrency(customerTransportReserve.reversals, customerTransportReserve.currency)}`
                    : ''}
                  {' · Excluded from customer statements & PDFs'}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Net Accumulated
                </div>
                <div className="font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-white">
                  {formatCurrency(
                    customerTransportReserve.netAccumulatedContributions,
                    customerTransportReserve.currency
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Main Ledger Card */}
          <div className="surface overflow-hidden">
            <div className="p-4 pb-3 border-b border-slate-200 dark:border-white/[0.08] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FileText className="h-4 w-4 text-brand-600 dark:text-brand-400" />
                  <h2 className="section-title">Invoices &amp; Account Activity</h2>
                </div>
                <div className="flex items-center gap-2">
                  <Button variant="secondary" size="sm" onClick={handleExportCsv}>
                    <Download className="h-3.5 w-3.5" />
                    Export CSV
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-2xs text-slate-500 dark:text-slate-400">
                <span>
                  Payment Term:{' '}
                  <strong className="text-slate-800 dark:text-slate-200">{selectedCustomer.terms}</strong>
                </span>
                <span>
                  Account Receivable:{' '}
                  <strong className="text-slate-800 dark:text-slate-200">
                    {selectedCustomer.customerCode} - {selectedCustomer.companyName}
                  </strong>
                </span>
                <span>
                  Primary Contact:{' '}
                  <strong className="text-slate-800 dark:text-slate-200">{selectedCustomer.name || '—'}</strong>
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <Tabs<DetailTab>
                  ariaLabel="Customer detail sections"
                  value={detailTab}
                  onChange={setDetailTab}
                  tabs={[
                    { id: 'invoices', label: 'Invoices', badge: customerInvoices.length },
                    { id: 'statements', label: 'Statement of Account', badge: statements.length },
                    { id: 'open', label: 'Open Invoices', badge: openInvoices.length },
                    { id: 'intelligence_360', label: 'Customer 360' },
                    { id: 'crm_360', label: 'Activity & CRM' },
                    { id: 'contacts_branches', label: 'Contacts & Addresses', badge: customerBranches.length },
                    { id: 'pricing', label: 'Pricing' },
                    { id: 'contracts', label: 'Contracts' },
                    { id: 'advances', label: 'Advances' },
                    { id: 'communications', label: 'Communication History' },
                    { id: 'permits_fx', label: 'Permits & FX', badge: customerPermits.length },
                  ]}
                />
              </div>
            </div>

            {(detailTab === 'invoices' || detailTab === 'open') && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-100 dark:border-white/[0.06] bg-slate-50/60 dark:bg-white/[0.01]">
                  <div className="relative w-full sm:w-64">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={invoiceSearch}
                      onChange={e => setInvoiceSearch(e.target.value)}
                      placeholder="Search invoice # or notes..."
                      className="app-input pl-8"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="text-2xs font-semibold text-slate-500">Sort by</label>
                    <div className="w-44 min-w-28">
                      <select
                        value={invoiceSort}
                        onChange={e => setInvoiceSort(e.target.value as any)}
                        className="app-input"
                      >
                        <option value="date_desc">Date (Newest)</option>
                        <option value="date_asc">Date (Oldest)</option>
                        <option value="total_desc">Total (High–Low)</option>
                        <option value="balance_desc">Balance Due</option>
                      </select>
                    </div>
                  </div>
                </div>

                {isMobileView ? (
                  pagedDetailInvoices.length === 0 ? (
                    <div className="px-4 py-10 text-center text-xs text-slate-400">
                      {detailTab === 'open'
                        ? 'No open invoices outstanding for this customer.'
                        : 'No active invoices posted for this customer.'}
                    </div>
                  ) : (
                    <div className="compact-txn-list">
                      {pagedDetailInvoices.map(inv => {
                        const pStatus = invoicePaymentTone(inv, todayStr);
                        const previewKind: DocumentPreviewKind = inv.isSalesReceipt ? 'sales_receipt' : 'invoice';
                        return (
                          <CompactTransactionCard
                            key={inv.id}
                            muted={inv.status === 'voided'}
                            onClick={() => {
                              openInvoiceRecord({
                                invoiceId: inv.id,
                                invoiceNumber: inv.invoiceNumber,
                                tab: 'invoices',
                                mode: 'highlight',
                              });
                              setCurrentView('invoices');
                            }}
                            primaryId={inv.invoiceNumber}
                            subtitle={inv.customerName || selectedCustomer?.companyName || ''}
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
                            currencyTag={inv.currencyCode && inv.currencyCode !== currency ? inv.currencyCode : null}
                            amount={formatCurrency(inv.balanceDue, custCurrency)}
                            amountTone={inv.balanceDue > 0 ? 'open' : 'paid'}
                            meta={
                              <CompactTxnMeta
                                items={[
                                  formatCompactTxnDate(inv.invoiceDate),
                                  `Total ${formatCurrency(inv.total, custCurrency)}`,
                                  `Paid ${formatCurrency(inv.amountPaid, custCurrency)}`,
                                ]}
                              />
                            }
                            actions={
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleOpenPreview(previewKind, inv.id)}
                                  className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-slate-200 px-2.5 text-2xs font-medium text-slate-700 dark:border-white/10 dark:text-slate-200"
                                >
                                  <FileText className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
                                  PDF
                                </button>
                                {renderCustomerInvoiceActions(inv)}
                              </div>
                            }
                          />
                        );
                      })}
                    </div>
                  )
                ) : (
                  <div className="overflow-x-auto">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Reference</th>
                          <th className="numeric-cell">Total</th>
                          <th className="numeric-cell">Paid</th>
                          <th className="numeric-cell">Balance Due</th>
                          <th>Date</th>
                          <th>Invoice PDF</th>
                          <th className="text-center">Payment Status</th>
                          <th className="text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pagedDetailInvoices.length === 0 ? (
                          <tr>
                            <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                              {detailTab === 'open'
                                ? 'No open invoices outstanding for this customer.'
                                : 'No active invoices posted for this customer.'}
                            </td>
                          </tr>
                        ) : (
                          pagedDetailInvoices.map(inv => {
                            const pStatus = invoicePaymentTone(inv, todayStr);
                            const previewKind: DocumentPreviewKind = inv.isSalesReceipt ? 'sales_receipt' : 'invoice';
                            return (
                              <tr key={inv.id}>
                                <td>
                                  <RecordNumberLink
                                    number={inv.invoiceNumber}
                                    title={`Open & highlight ${inv.invoiceNumber} in Invoices`}
                                    onClick={() => {
                                      openInvoiceRecord({
                                        invoiceId: inv.id,
                                        invoiceNumber: inv.invoiceNumber,
                                        tab: 'invoices',
                                        mode: 'highlight',
                                      });
                                      setCurrentView('invoices');
                                    }}
                                  />
                                </td>
                                <td className="numeric-cell font-mono font-bold tabular-nums">
                                  {formatCurrency(inv.total, custCurrency)}
                                </td>
                                <td className="numeric-cell font-mono text-emerald-600 dark:text-emerald-400 tabular-nums">
                                  {formatCurrency(inv.amountPaid, custCurrency)}
                                </td>
                                <td className="numeric-cell font-mono font-bold text-brand-700 dark:text-brand-300 tabular-nums">
                                  {formatCurrency(inv.balanceDue, custCurrency)}
                                </td>
                                <td className="font-mono text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                  {inv.invoiceDate}
                                </td>
                                <td>
                                  <button
                                    type="button"
                                    onClick={() => void handleOpenPreview(previewKind, inv.id)}
                                    className="inline-flex items-center gap-1.5 font-mono text-xs font-medium text-slate-700 hover:text-brand-700 dark:text-slate-300 dark:hover:text-brand-300"
                                  >
                                    <FileText className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
                                    <span>{inv.invoiceNumber}</span>
                                  </button>
                                </td>
                                <td className="text-center">
                                  <StatusBadge tone={pStatus.tone}>{pStatus.label}</StatusBadge>
                                </td>
                                <td className="text-right">{renderCustomerInvoiceActions(inv)}</td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                )}

                {activeDetailInvoices.length > INV_PAGE_SIZE && (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 py-3 text-caption text-slate-600 dark:border-white/[0.08] dark:text-slate-300">
                    <span>
                      Page <strong className="text-slate-900 dark:text-white">{invoicePage}</strong> of{' '}
                      {totalInvoicePages}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={invoicePage <= 1}
                        onClick={() => setInvoicePage(p => Math.max(1, p - 1))}
                      >
                        Previous
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={invoicePage >= totalInvoicePages}
                        onClick={() => setInvoicePage(p => Math.min(totalInvoicePages, p + 1))}
                      >
                        Next
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}

            {detailTab === 'statements' && (
              <div className="p-4 space-y-5">
                <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/80 p-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="text-xs text-slate-600 dark:text-slate-300">
                      Generate an independent billing-account statement or a consolidated institution view.
                    </div>
                    <div className="flex items-center gap-2">
                      <Button variant="secondary" size="sm" onClick={() => handleOpenStatement(selectedCustomer.id)}>
                        <FileText className="h-3.5 w-3.5" />
                        Generate Statement
                      </Button>
                      {canSendStatements && (
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={busy}
                          onClick={() => handleEmailStatement(selectedCustomer.id)}
                        >
                          <Mail className="h-3.5 w-3.5" />
                          Email Statement
                        </Button>
                      )}
                    </div>
                  </div>

                  {customerBranches.length > 0 && (
                    <div className="flex flex-wrap items-center gap-3 border-t border-slate-200/80 pt-3 dark:border-white/[0.06]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-2xs font-semibold uppercase tracking-wider text-slate-500 mr-1">
                          Statement Type:
                        </span>
                        <button
                          type="button"
                          onClick={() => setStatementType('individual')}
                          className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                            statementType === 'individual'
                              ? 'bg-brand-600 text-white'
                              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-slate-800 dark:text-slate-300'
                          }`}
                        >
                          Individual Account Statement
                        </button>
                        <button
                          type="button"
                          onClick={() => setStatementType('consolidated')}
                          className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                            statementType === 'consolidated'
                              ? 'bg-brand-600 text-white'
                              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-slate-800 dark:text-slate-300'
                          }`}
                        >
                          Consolidated Institution Statement
                        </button>
                      </div>

                      {statementType === 'individual' && (
                        <div className="flex items-center gap-2">
                          <label htmlFor="cust-center-branch-scope" className="text-2xs font-semibold uppercase tracking-wider text-slate-500">
                            Billing Account:
                          </label>
                          <select
                            id="cust-center-branch-scope"
                            value={statementBranchId != null ? String(statementBranchId) : ''}
                            onChange={e => setStatementBranchId(e.target.value ? Number(e.target.value) : null)}
                            className="app-input min-w-[210px]"
                          >
                            <option value="">Head Office (Main Account Only)</option>
                            {customerBranches.map(b => (
                              <option key={b.id} value={String(b.id)}>
                                {b.branchName}{b.branchCode ? ` (${b.branchCode})` : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <StatusBadge tone={statementType === 'consolidated' ? 'info' : statementBranchId != null ? 'warning' : 'neutral'}>
                        {statementType === 'consolidated'
                          ? 'Scope: Consolidated Institution (All Accounts)'
                          : statementBranchId != null
                            ? `Scope: ${customerBranches.find(b => b.id === statementBranchId)?.branchName || 'Branch'}`
                            : 'Scope: Head Office Only'}
                      </StatusBadge>
                    </div>
                  )}
                </div>

                {/* Statement Archive */}
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                      Statement History
                    </h3>
                    <span className="text-2xs font-mono text-slate-500">{statements.length} Saved</span>
                  </div>
                  {statements.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-xs text-slate-400 dark:border-white/10">
                      No statements archived yet.
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-white/[0.08]">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Statement Date</th>
                            <th>Account / Scope</th>
                            <th>Period</th>
                            <th className="numeric-cell">Closing Balance</th>
                            <th>Status</th>
                            <th className="text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {statements.map(s => {
                            const scopeBadge =
                              s.statementScope === 'consolidated'
                                ? 'Consolidated Institution'
                                : s.statementScope === 'head_office'
                                  ? 'Head Office'
                                  : s.branchName || 'Individual';
                            return (
                            <tr key={s.statementId}>
                              <td className="font-mono font-bold">{s.statementDate}</td>
                              <td>
                                <StatusBadge tone={s.statementScope === 'consolidated' ? 'info' : s.branchId ? 'warning' : 'neutral'}>
                                  {scopeBadge}
                                </StatusBadge>
                              </td>
                              <td className="font-mono text-slate-500">
                                {s.periodStart} → {s.periodEnd}
                              </td>
                              <td className="numeric-cell font-mono font-bold">
                                {formatCurrency(s.closingBalance, custCurrency)}
                              </td>
                              <td>
                                <StatusBadge tone={s.emailedAt ? 'success' : 'neutral'}>
                                  {s.emailedAt ? 'Emailed' : 'Archived'}
                                </StatusBadge>
                              </td>
                              <td className="text-right">
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() =>
                                    handleOpenStatement(selectedCustomer.id, s.periodStart, s.periodEnd, {
                                      statementType: s.statementScope === 'consolidated' ? 'consolidated' : 'individual',
                                      branchId: s.branchId ?? null,
                                      saveSnapshot: false,
                                    })
                                  }
                                >
                                  View
                                </Button>
                              </td>
                            </tr>
                          );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Unapplied Receipts */}
                <div className="border-t border-slate-200 pt-4 dark:border-white/[0.08]">
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                      Unapplied Receipts
                    </h3>
                    <span className="text-2xs font-mono text-slate-500">{unappliedPayments.length} Available</span>
                  </div>
                  {unappliedPayments.length === 0 ? (
                    <div className="text-xs text-slate-400">No unapplied customer receipts.</div>
                  ) : (
                    <div className="space-y-3">
                      <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-white/[0.08]">
                        <table className="data-table font-mono">
                          <thead>
                            <tr>
                              <th>Payment #</th>
                              <th>Billing Account</th>
                              <th>Date</th>
                              <th>Method</th>
                              <th className="numeric-cell">Unapplied</th>
                            </tr>
                          </thead>
                          <tbody>
                            {unappliedPayments.map(p => (
                              <tr key={p.paymentId}>
                                <td>
                                  <RecordNumberLink
                                    number={p.paymentNumber}
                                    title={`Open & highlight ${p.paymentNumber} in Payments`}
                                    onClick={() => {
                                      openInvoiceRecord({
                                        paymentId: p.paymentId,
                                        paymentNumber: p.paymentNumber,
                                        tab: 'payments',
                                        mode: 'highlight',
                                      });
                                      setCurrentView('payments');
                                    }}
                                  />
                                </td>
                                <td className="font-sans text-xs text-slate-700 dark:text-slate-300">
                                  {p.effectiveBranchName || p.branchName || (customerBranches.length > 0 ? 'Head Office' : 'Main Account')}
                                </td>
                                <td className="text-slate-500">{p.paymentDate}</td>
                                <td className="font-sans text-slate-500">{p.paymentMethod}</td>
                                <td className="numeric-cell font-bold text-amber-600 dark:text-amber-400">
                                  {formatCurrency(p.unapplied, p.currencyCode || currency)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {canAllocate && customerInvoices.some(i => i.balanceDue > 0) && (
                        <form onSubmit={handleAllocate} className="flex flex-wrap items-end gap-2 pt-2">
                          <div>
                            <label className="app-label">Receipt</label>
                            <select
                              value={allocation.paymentId}
                              onChange={e => setAllocation(p => ({ ...p, paymentId: e.target.value }))}
                              className="app-input min-w-[180px]"
                            >
                              <option value="">Select receipt…</option>
                              {unappliedPayments.map(p => (
                                <option key={p.paymentId} value={p.paymentId}>
                                  {p.paymentNumber} ({p.effectiveBranchName || p.branchName || 'Head Office'}) · {formatCurrency(p.unapplied, p.currencyCode || currency)}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="app-label">Invoice</label>
                            <select
                              value={allocation.invoiceId}
                              onChange={e => setAllocation(p => ({ ...p, invoiceId: e.target.value }))}
                              className="app-input min-w-[200px]"
                            >
                              <option value="">Select invoice…</option>
                              {customerInvoices
                                .filter(i => i.balanceDue > 0)
                                .map(i => (
                                  <option key={i.id} value={i.id}>
                                    {i.invoiceNumber} ({i.branchName || (customerBranches.length > 0 ? 'Head Office' : 'Main')}) · {formatCurrency(i.balanceDue, currency)} due
                                  </option>
                                ))}
                            </select>
                          </div>
                          <div>
                            <label className="app-label">Amount (optional)</label>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={allocation.amount}
                              onChange={e => setAllocation(p => ({ ...p, amount: e.target.value }))}
                              placeholder="Full remaining"
                              className="app-input w-36 font-mono"
                            />
                          </div>
                          <Button
                            type="submit"
                            variant="primary"
                            size="sm"
                            disabled={busy || !allocation.paymentId || !allocation.invoiceId}
                          >
                            Apply Receipt
                          </Button>
                        </form>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {detailTab === 'intelligence_360' && (
              <Customer360IntelligenceTab
                customerId={Number(selectedCustomer.id)}
                currency={selectedCustomer.currencyCode || currency}
                canWriteCustomer={hasPermission('customers:write')}
                canWriteComms={hasPermission('communications:write')}
                canUseAi={hasPermission('ai:read')}
                onOpenTimeline={() => setDetailTab('communications')}
                onOpenCommsInbox={() => setCurrentView('communications-inbox')}
              />
            )}
            {detailTab === 'crm_360' && (
              <CustomerCrm360Tab
                customerId={Number(selectedCustomer.id)}
                customerType={selectedCustomer.customerType ?? undefined}
                accountRole={(selectedCustomer as any).accountRole}
                currency={selectedCustomer.currencyCode || currency}
                canWrite={hasPermission('customers:write')}
                onNavigateRoute={hash => {
                  window.location.hash = hash;
                }}
              />
            )}
            {detailTab === 'contacts_branches' && (
              <div className="p-4 space-y-5">
                <CustomerContactsTab customerId={selectedCustomer.id} />
                <CustomerBranchesTab customerId={selectedCustomer.id} />
              </div>
            )}

            {detailTab === 'pricing' && (
              <div className="p-4">
                <CustomerPricingTab
                  customerId={Number(selectedCustomer.id)}
                  customerName={selectedCustomer.companyName}
                  currency={selectedCustomer.currencyCode || currency}
                  onUpdated={() => {
                    void loadCustomerDetail(selectedCustomer.id);
                    void loadData();
                  }}
                />
              </div>
            )}

            {detailTab === 'communications' && (
              <CustomerCommunicationHistoryPanel
                customerId={selectedCustomer.id}
                customerName={selectedCustomer.companyName}
              />
            )}

            {detailTab === 'contracts' && selectedCustomer && (
              <CustomerContractsTab
                customerId={selectedCustomer.id}
                customerName={selectedCustomer.companyName || selectedCustomer.name || 'Customer'}
                customerPhone={selectedCustomer.phone}
                customerEmail={selectedCustomer.email}
                branches={customerBranches.map(b => ({ id: b.id, branchName: b.branchName }))}
              />
            )}

            {detailTab === 'advances' && selectedCustomer && (
              <CustomerAdvancesTab
                customerId={selectedCustomer.id}
                customerName={selectedCustomer.companyName || selectedCustomer.name || 'Customer'}
                onOpenAdvancesView={() => setCurrentView('customer-advances')}
                onOpenPaymentsView={() => setCurrentView('invoices')}
              />
            )}

            {detailTab === 'permits_fx' && (
              <div className="p-4 space-y-5">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-200">
                      Reseller &amp; Tax Exemption Permits
                    </h3>
                    <p className="text-2xs text-slate-500">Active certificates override tax calculation on customer invoices.</p>
                  </div>
                  {canWrite && (
                    <Button variant="secondary" size="sm" onClick={() => setShowAddPermit(true)}>
                      <Plus className="h-3.5 w-3.5 text-emerald-600" />
                      Add Permit
                    </Button>
                  )}
                </div>

                {customerPermits.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-xs text-slate-400 dark:border-white/10">
                    No reseller or tax exemption permits recorded for this customer.
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-white/[0.08]">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Permit #</th>
                          <th>Jurisdiction</th>
                          <th>Expires</th>
                          <th>Notes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {customerPermits.map(p => (
                          <tr key={p.id}>
                            <td className="font-mono font-bold">#{p.permitNumber}</td>
                            <td>{p.jurisdiction || p.state || 'N/A'}</td>
                            <td className="font-mono">{p.expiresAt || 'No expiry'}</td>
                            <td className="text-slate-500">{p.notes || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {canRevalueFx && (
                  <div className="border-t border-slate-200 pt-4 dark:border-white/[0.08] space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-200">
                        Period-End FX Revaluation
                      </h3>
                      <Button variant="secondary" size="sm" onClick={() => setShowFxPanel(v => !v)}>
                        {showFxPanel ? 'Hide' : 'Open Tool'}
                      </Button>
                    </div>
                    {showFxPanel && (
                      <div className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-white/[0.08] text-xs">
                        <div className="flex flex-wrap items-end gap-2">
                          <div>
                            <label className="app-label">As of</label>
                            <input
                              type="date"
                              value={fx.asOfDate}
                              onChange={e => setFx(p => ({ ...p, asOfDate: e.target.value }))}
                              className="app-input w-40"
                            />
                          </div>
                          <div>
                            <label className="app-label">Currency (optional)</label>
                            <input
                              value={fx.currencyCode}
                              maxLength={3}
                              onChange={e => setFx(p => ({ ...p, currencyCode: e.target.value.toUpperCase() }))}
                              placeholder="ALL"
                              className="app-input w-24 font-mono"
                            />
                          </div>
                          <Button variant="secondary" size="sm" onClick={handlePreviewFx} disabled={busy}>
                            Preview
                          </Button>
                          <Button
                            variant="primary"
                            size="sm"
                            onClick={handlePostFx}
                            disabled={busy || !fx.preview || fx.preview.posted}
                          >
                            Post Revaluation
                          </Button>
                        </div>

                        {fx.preview && (
                          <div className="space-y-2">
                            <div className="font-mono text-2xs text-slate-600 dark:text-slate-300">
                              {fx.preview.invoiceCount} invoices · gain {formatCurrency(fx.preview.totalGain, currency)} ·
                              loss {formatCurrency(fx.preview.totalLoss, currency)} · net{' '}
                              {formatCurrency(fx.preview.netAdjustment, currency)}
                            </div>
                            <div className="overflow-x-auto">
                              <table className="data-table font-mono">
                                <thead>
                                  <tr>
                                    <th>Invoice</th>
                                    <th>Ccy</th>
                                    <th className="numeric-cell">Foreign</th>
                                    <th className="numeric-cell">Closing Rate</th>
                                    <th className="numeric-cell">Revalued</th>
                                    <th className="numeric-cell">Gain/Loss</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {fx.preview.lines.map((l: any) => (
                                    <tr key={l.invoiceId}>
                                      <td>
                                        <RecordNumberLink
                                          number={l.invoiceNumber}
                                          onClick={() => {
                                            openInvoiceRecord({
                                              invoiceId: l.invoiceId,
                                              invoiceNumber: l.invoiceNumber,
                                              tab: 'invoices',
                                              mode: 'highlight',
                                            });
                                            setCurrentView('invoices');
                                          }}
                                        />
                                      </td>
                                      <td>{l.currencyCode}</td>
                                      <td className="numeric-cell">{l.foreignBalance.toFixed(2)}</td>
                                      <td className="numeric-cell">{l.closingRate}</td>
                                      <td className="numeric-cell">
                                        {formatCurrency(l.revaluedBaseBalance, currency)}
                                      </td>
                                      <td
                                        className={`numeric-cell font-bold ${
                                          l.gainLoss < 0 ? 'text-rose-600' : 'text-emerald-600'
                                        }`}
                                      >
                                        {formatCurrency(l.gainLoss, currency)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}

                        {fx.runs.length > 0 && (
                          <div className="text-2xs font-mono text-slate-500">
                            Last posted: {fx.runs[0].asOfDate} · gain {formatCurrency(fx.runs[0].totalGain, currency)} ·
                            loss {formatCurrency(fx.runs[0].totalLoss, currency)}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Secure File Upload Modal linked to Customer */}
      <SecureUploadModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        defaultEntityType="customer"
        defaultEntityId={selectedCustomer.id}
        onUploaded={async () => {
          triggerShortcutNotice('File uploaded to customer profile');
          await loadCustomerDetail(selectedCustomer.id);
        }}
      />

      {/* Add Permit Modal */}
      <ModalShell open={Boolean(showAddPermit && selectedCustomer)} onClose={() => setShowAddPermit(false)} size="md">
        <ModalHeader
          title="Add Reseller / Exemption Permit"
          icon={<ShieldCheck className="h-4 w-4" />}
          onClose={() => setShowAddPermit(false)}
        />
        <form onSubmit={handleCreatePermit} className="flex min-h-0 flex-1 flex-col">
          <ModalBody className="space-y-4">
            <FormField label="Permit / Certificate Number" required>
              <input
                required
                value={newPermit.permitNumber}
                onChange={e => setNewPermit(p => ({ ...p, permitNumber: e.target.value }))}
                className="app-input font-mono"
              />
            </FormField>
            <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3">
              <FormField label="Jurisdiction">
                <input
                  value={newPermit.jurisdiction}
                  onChange={e => setNewPermit(p => ({ ...p, jurisdiction: e.target.value }))}
                  className="app-input"
                />
              </FormField>
              <FormField label="Expiry Date">
                <input
                  type="date"
                  value={newPermit.expiresAt}
                  onChange={e => setNewPermit(p => ({ ...p, expiresAt: e.target.value }))}
                  className="app-input font-mono"
                />
              </FormField>
            </div>
          </ModalBody>
          <ModalFooter
            right={
              <>
                <Button variant="secondary" onClick={() => setShowAddPermit(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="emerald">
                  Save Permit
                </Button>
              </>
            }
          />
        </form>
      </ModalShell>

      {/* Unified Statement Preview Modal */}
      <CustomerStatementModal
        isOpen={Boolean(statementModalTarget)}
        onClose={() => setStatementModalTarget(null)}
        customerId={statementModalTarget?.customerId}
        lockCustomer
        customersOverride={customers}
        initialPeriodStart={statementModalTarget?.periodStart}
        initialPeriodEnd={statementModalTarget?.periodEnd}
        initialStatementType={statementModalTarget?.statementType}
        initialBranchId={statementModalTarget?.branchId}
        saveSnapshotOnOpen={statementModalTarget?.saveSnapshotOnOpen}
        onHistoryChanged={() => {
          if (selectedCustomer) {
            void commercialApi
              .listCustomerStatements(selectedCustomer.id)
              .then(list => setStatements(list))
              .catch(() => {});
          }
        }}
        showHistory={detailTab !== 'statements'}
      />

      <SendDocumentModal
        open={Boolean(sendStatementDoc)}
        onClose={() => setSendStatementDoc(null)}
        document={sendStatementDoc}
      />
      <div className="mt-4">
        <AiAssistPanel
          title="Prime Intelligence — Customers & AR"
          moduleName="customers"
          entityType={selectedCustomerId ? 'customer' : undefined}
          entityId={selectedCustomerId ?? undefined}
          context={selectedCustomerId ? `Customer ID #${selectedCustomerId}` : 'Customers & Receivables Workspace'}
          suggestions={[
            'Who are our highest overdue customers?',
            'Summarize customer ageing and collection risks',
            'Check receivable exposure trends',
          ]}
        />
      </div>
    </PageShell>
  );
};
