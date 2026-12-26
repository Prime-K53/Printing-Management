import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AiAssistPanel } from '../ai/AiAssistPanel';
import { useAccounting } from '../../context/AccountingContext';
import { downloadSafeCsv } from '../../utils/csv';
import { excelApi } from '../../services/excelApi';
import { useAuth } from '../../context/AuthContext';
import { ACCOUNTING_UPDATED_EVENT, accountingApi, ApiAccount } from '../../services/accountingApi';
import { ApiBill, ApiPurchaseOrder, ApiVendor, commercialApi } from '../../services/commercialApi';
import { printingApi, type ApiPrintingJob } from '../../services/printingApi';
import { useFxRates } from '../../hooks/useFxRates';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { Pagination, pageSlice } from '../common/Pagination';
import { FinancialDataNotice } from '../common/FinancialDataNotice';
import { resolveFinancialFigureState } from '../common/financialDataState';
import { formatCurrency } from '../../utils/currency';
import {
  confirmActionModal,
  ResponsiveCardSortBar,
  ResponsiveDetailSheet,
  ResponsiveTableCard,
  formatShortCardDate,
  type ResponsiveSortDirection,
  type ResponsiveTableRowDetails,
  type ResponsiveTableSortOption,
} from '../../design-system';
import { useBackendDocumentPreview } from '../../hooks/useBackendDocumentPreview';
import { parseWorkspaceLocation } from '../../routing/workspaceRoutes';
import {
  consumePendingViewTabTarget,
  OPEN_BILL_EVENT,
  OPEN_VIEW_TAB_EVENT,
  consumePendingBillTarget,
  openBillRecord,
  type BillOpenTarget,
  type ViewTabTarget,
} from '../../services/recordNavigation';
import { RecordNumberLink } from '../common/RecordNumberLink';
import { TableSelectionBar } from '../common/TableSelectionBar';
import {
  Button,
  CompactStatusPill,
  CompactTransactionCard,
  CompactTxnMeta,
  FormField,
  InlineAlert,
  LoadingState,
  MetricTile,
  MobileRecordCard,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  PageHeader,
  PageShell,
  StatusBadge,
  formatCompactTxnDate,
  type CompactAmountTone,
  type CompactStatusTone,
} from '../common/ui';
import { AdvancedActionsMenu } from '../actions/AdvancedActionsMenu';
import { resolveActions } from '../../actions/evaluateActions';
import type {
  ActionEligibilityContext,
  AdvancedActionDefinition,
  ResolvedAdvancedAction,
} from '../../actions/types';
import {
  TransactionDetailDrawer,
  TransactionActionMenu,
  TransactionContextMenu,
  TransactionSelectionProvider,
  useTransactionSelection,
  TransactionAuditTimeline,
  useTransactionAudit,
  createTransactionRef,
  type DetailSection,
} from '../../transaction-interaction';
import { ThreeWayMatchInspectionModal } from '../modals/ThreeWayMatchInspectionModal';
import { BatchPaymentRunModal } from '../modals/BatchPaymentRunModal';
import { NewPurchaseOrderModal } from '../modals/NewPurchaseOrderModal';
import { PayBillsModal } from '../modals/PayBillsModal';
import { PurchaseOrderDetailsWorkspace } from '../documents/PurchaseOrderDetailsWorkspace';
import { BillDetailsWorkspace } from '../documents/BillDetailsWorkspace';
import {
  GoodsReceiptDetailsWorkspace,
  RequisitionDetailsWorkspace,
  SupplierPaymentDetailsWorkspace,
  VendorCreditDetailsWorkspace,
} from '../documents/ProcurementSubWorkspaces';
import { AutoProcurementPanel } from '../procurement/AutoProcurementPanel';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import {
  Receipt,
  Plus,
  Search,
  Clock,
  Building2,
  DollarSign,
  Copy,
  X,
  Ban,
  Banknote,
  PackageCheck,
  FilePlus,
  AlertTriangle,
  Loader2,
  ClipboardList,
  Package,
  ArrowRight,
  CheckCircle2,
  FileText,
  Trash2,
  Download,
  Eye,
  BookOpen,
  Layers,
  ArrowUpDown,
} from 'lucide-react';

export type PurchasingTab =
  | 'bills'
  | 'purchaseOrders'
  | 'replenishment'
  | 'requisitions'
  | 'goodsReceipts'
  | 'payments'
  | 'vendorCredits';

export interface BillsViewProps {
  /**
   * Standalone module mode: pin a single purchasing section and present it
   * as its own workspace page without sibling module tabs.
   */
  lockedTab?: PurchasingTab;
  title?: string;
  subtitle?: string;
}

interface BillsTableProps<TRow extends { id: number }> {
  rows: TRow[];
  colSpan: number;
  emptyMessage: string;
  renderHeader: () => React.ReactNode;
  renderCells: (row: TRow) => React.ReactNode;
  renderMobileCard?: (
    row: TRow,
    ctx: {
      selected: boolean;
      onToggleSelect: () => void;
      isHighlighted: boolean;
      voided: boolean;
      onOpenSheet: (details: ResponsiveTableRowDetails, triggerEl: HTMLElement | null) => void;
    }
  ) => React.ReactNode;
  onRowClick: (row: TRow) => void;
  onRowContextMenu?: (row: TRow, point: { x: number; y: number }) => void;
  selectedId?: number | null;
  highlightedId?: number | null;
  recordIdPrefix?: string;
  isRowVoided?: (row: TRow) => boolean;
  toolbar?: React.ReactNode;
  footer?: React.ReactNode;
  sortOptions?: ResponsiveTableSortOption[];
  sortKey?: string;
  sortDir?: ResponsiveSortDirection;
  onSortChange?: (key: string, dir: ResponsiveSortDirection) => void;
  sortLabel?: string;
  notify: (message: string, tone?: 'success' | 'error' | 'warning' | 'info') => void;
  exportName: string;
  exportRows: (rows: TRow[]) => any[][];
  exportHeader: string[];
}

function BillsTableInner<TRow extends { id: number }>({
  rows,
  colSpan,
  emptyMessage,
  renderHeader,
  renderCells,
  renderMobileCard,
  onRowClick,
  onRowContextMenu,
  selectedId = null,
  highlightedId = null,
  recordIdPrefix = 'bill',
  isRowVoided,
  toolbar,
  footer,
  sortOptions,
  sortKey,
  sortDir = 'desc',
  onSortChange,
  sortLabel = 'Sort bills',
  notify,
  exportName,
  exportRows,
  exportHeader,
}: BillsTableProps<TRow>) {
  const [sheetDetails, setSheetDetails] = useState<ResponsiveTableRowDetails | null>(null);
  const sheetTriggerRef = React.useRef<HTMLElement | null>(null);
  const selection = useTransactionSelection();
  useEffect(() => {
    selection.setOrderedIds(rows.map((r) => r.id));
  }, [rows, selection]);
  const selectedRows = rows.filter((r) => selection.isSelected(r.id));
  const allSelected = rows.length > 0 && rows.every((r) => selection.isSelected(r.id));

  const openSheet = (details: ResponsiveTableRowDetails, triggerEl: HTMLElement | null) => {
    sheetTriggerRef.current = triggerEl;
    setSheetDetails(details);
  };

  const closeSheet = () => {
    setSheetDetails(null);
    window.setTimeout(() => sheetTriggerRef.current?.focus(), 0);
  };

  const exportSelected = () => {
    downloadSafeCsv(exportName, exportHeader, exportRows(selectedRows));
    notify(`Exported ${selectedRows.length} record(s)`);
  };

  const hasCards = Boolean(renderMobileCard);

  return (
    <>
      <TableSelectionBar
        count={selectedRows.length}
        onExportCsv={exportSelected}
        onClear={() => selection.clear()}
      />
      <div className={`${hasCards ? 'responsive-table-shell ' : ''}surface overflow-hidden`}>
        {toolbar}
        {hasCards && (
          <div className="rt-card-view" data-rt-view="cards">
            {sortOptions && sortOptions.length > 0 && sortKey && onSortChange ? (
              <ResponsiveCardSortBar
                sortOptions={sortOptions}
                sortKey={sortKey}
                sortDir={sortDir}
                onSortChange={onSortChange}
                sortLabel={sortLabel}
                selectAll={{
                  checked: allSelected,
                  onToggle: () => (allSelected ? selection.clear() : selection.selectAll(rows.map((r) => r.id))),
                  label: 'Select all rows',
                }}
              />
            ) : (
              rows.length > 0 && (
                <label className="flex min-h-[40px] items-center gap-2 border-b border-slate-200/80 bg-slate-50/70 px-3 text-xs font-medium text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
                  <input
                    type="checkbox"
                    aria-label="Select all rows"
                    checked={allSelected}
                    onChange={() => (allSelected ? selection.clear() : selection.selectAll(rows.map((r) => r.id)))}
                  />
                  Select all on page ({rows.length})
                </label>
              )
            )}
            {rows.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-slate-500">
                {emptyMessage}
              </div>
            ) : (
              <div>
                {rows.map((row) => {
                  const isSelected = selection.isSelected(row.id);
                  const isHighlighted = highlightedId === row.id;
                  const voided = isRowVoided ? isRowVoided(row) : false;
                  return renderMobileCard!(row, {
                    selected: isSelected,
                    onToggleSelect: () => selection.toggle(row.id),
                    isHighlighted,
                    voided,
                    onOpenSheet: openSheet,
                  });
                })}
              </div>
            )}
          </div>
        )}
        <div className={`${hasCards ? 'rt-desktop-view ' : ''}overflow-x-auto`} data-rt-view="table">
          <table className="data-table">
            <thead>
              <tr>
                <th className="w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all rows"
                    checked={allSelected}
                    onChange={() => (allSelected ? selection.clear() : selection.selectAll(rows.map((r) => r.id)))}
                  />
                </th>
                {renderHeader()}
              </tr>
            </thead>
              <tbody className="font-mono">
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={colSpan + 1} className="px-4 py-10 text-center text-slate-500 font-sans">
                      {emptyMessage}
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => {
                    const isSelected = selection.isSelected(row.id);
                    const isHighlighted = highlightedId === row.id;
                    const voided = isRowVoided ? isRowVoided(row) : false;
                    return (
                      <tr
                        key={row.id}
                        data-record-id={`${recordIdPrefix}-${row.id}`}
                        data-highlighted={isHighlighted ? 'true' : undefined}
                        onClick={() => onRowClick(row)}
                        onContextMenu={
                          onRowContextMenu
                            ? (e) => {
                                e.preventDefault();
                                onRowContextMenu(row, { x: e.clientX, y: e.clientY });
                              }
                            : undefined
                        }
                        className={`cursor-pointer ${
                          voided ? 'opacity-60' : ''
                        } ${
                          isHighlighted
                            ? 'bg-brand-50/95 dark:bg-brand-900/35 ring-2 ring-inset ring-brand-500/80 dark:ring-brand-400/80'
                            : isSelected
                            ? 'bg-blue-50/70 dark:bg-blue-900/20'
                            : selectedId === row.id
                            ? 'bg-blue-50/70 dark:bg-blue-900/20 ring-1 ring-inset ring-blue-200 dark:ring-blue-800'
                            : ''
                        }`}
                      >
                        <td className="align-top" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={`Select row ${row.id}`}
                            checked={isSelected}
                            onChange={(e) => selection.toggle(row.id, { shiftKey: (e.nativeEvent as MouseEvent).shiftKey })}
                          />
                        </td>
                        {renderCells(row)}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        {footer}
        {hasCards && (
          <ResponsiveDetailSheet
            open={Boolean(sheetDetails)}
            details={sheetDetails}
            onClose={closeSheet}
          />
        )}
      </div>
    </>
  );
}

export const BillsTable: React.FC<BillsTableProps<any>> = (props) => (
  <TransactionSelectionProvider>
    <BillsTableInner {...props} />
  </TransactionSelectionProvider>
);

function buildBillSections(bill: ApiBill, currency: string): DetailSection[] {
  return [
    {
      key: 'bill',
      title: 'Bill',
      fields: [
        { label: 'Bill #', value: bill.billNumber, mono: true },
        { label: 'Vendor', value: bill.vendorName },
        { label: 'Bill date', value: bill.billDate, mono: true },
        { label: 'Due date', value: bill.dueDate, mono: true },
        { label: 'Status', value: bill.status },
        { label: 'Match', value: bill.matchStatus || '—' },
        { label: 'Payment hold', value: bill.paymentHold ? 'Yes' : 'No' },
        { label: 'Currency', value: bill.currencyCode || currency },
      ],
    },
    {
      key: 'amounts',
      title: 'Amounts',
      fields: [
        { label: 'Total', value: formatCurrency(bill.total, currency), mono: true },
        { label: 'Paid', value: formatCurrency(bill.amountPaid, currency), mono: true, tone: 'emerald' },
        { label: 'Balance due', value: formatCurrency(bill.balanceDue, currency), mono: true, tone: 'rose' },
      ],
    },
  ];
}

function buildBillPaymentSections(bp: any, currency: string): DetailSection[] {
  return [
    {
      key: 'bp',
      title: 'Supplier payment',
      fields: [
        { label: 'Payment #', value: bp.paymentNumber, mono: true },
        { label: 'Vendor', value: bp.vendorName },
        { label: 'Date', value: bp.paymentDate, mono: true },
        { label: 'Check / ref', value: bp.checkNumber || 'EFT', mono: true },
        { label: 'Bank account', value: bp.bankAccountName },
        { label: 'Amount', value: formatCurrency(bp.amount, currency), mono: true, tone: 'emerald' },
        { label: 'Status', value: bp.isVoided ? 'Voided' : 'Posted' },
      ],
    },
  ];
}

export const BillsView: React.FC<BillsViewProps> = ({ lockedTab, title, subtitle }) => {
  const {
    companyProfile,
    tableDensity = 'comfortable',
    triggerShortcutNotice,
    showTransactionSuccess,
    activeFinancialYear,
    setActiveFinancialYearId,
    setCurrentView,
  } = useAccounting();
  const openDocumentPreviewFor = useBackendDocumentPreview();
  const { activeCompany, hasPermission, authenticated, permissions } = useAuth();
  const { width: billsViewportWidth } = useResponsiveHeader();
  const isBillsMobile = billsViewportWidth < 768;
  const currency = companyProfile.currency || 'K';
  const canWrite = hasPermission('bills:write');
  const cellPad = tableDensity === 'compact' ? 'px-4 py-2' : 'px-4 py-3';
  const [detailBill, setDetailBill] = useState<ApiBill | null>(null);
  const [detailBillPayment, setDetailBillPayment] = useState<any | null>(null);
  const [detailPo, setDetailPo] = useState<any | null>(null);
  const [poOpenId, setPoOpenId] = useState<number | null>(null);
  const [poWorkspace, setPoWorkspace] = useState<any | null>(null);
  const [poWorkspaceLoading, setPoWorkspaceLoading] = useState(false);
  const [poWorkspaceError, setPoWorkspaceError] = useState<string | null>(null);
  const poClickGuardRef = React.useRef<{ id: number; at: number } | null>(null);
  const poActiveIdRef = React.useRef<number | null>(null);
  const poReqSeqRef = React.useRef(0);

  const openPoWorkspace = useCallback(async (poId: number, force = false) => {
    const now = Date.now();
    if (
      !force &&
      poClickGuardRef.current &&
      poClickGuardRef.current.id === poId &&
      now - poClickGuardRef.current.at < 450
    ) {
      return;
    }
    poClickGuardRef.current = { id: poId, at: now };
    const seq = ++poReqSeqRef.current;
    if (poActiveIdRef.current !== poId) {
      poActiveIdRef.current = poId;
      setPoWorkspace(null);
    }
    setPoOpenId(poId);
    setPoWorkspaceLoading(true);
    setPoWorkspaceError(null);
    try {
      const ws = await commercialApi.getPurchaseOrderWorkspace(poId);
      if (seq === poReqSeqRef.current) {
        setPoWorkspace(ws);
      }
    } catch (err: any) {
      if (seq === poReqSeqRef.current) {
        setPoWorkspaceError(err?.message || 'Failed to load purchase order workspace');
      }
    } finally {
      if (seq === poReqSeqRef.current) {
        setPoWorkspaceLoading(false);
      }
    }
  }, []);

  type ProcDocKind = 'bill' | 'grn' | 'payment' | 'requisition' | 'vendorCredit';
  const [procWs, setProcWs] = useState<{ kind: ProcDocKind; id: number } | null>(null);
  const [procWsData, setProcWsData] = useState<any | null>(null);
  const [procWsLoading, setProcWsLoading] = useState(false);
  const [procWsError, setProcWsError] = useState<string | null>(null);
  const procClickGuardRef = React.useRef<{ key: string; at: number } | null>(null);
  const procActiveKeyRef = React.useRef<string | null>(null);
  const procReqSeqRef = React.useRef(0);

  const openProcWorkspace = useCallback(async (kind: ProcDocKind, id: number, force = false) => {
    const key = `${kind}:${id}`;
    const now = Date.now();
    if (
      !force &&
      procClickGuardRef.current &&
      procClickGuardRef.current.key === key &&
      now - procClickGuardRef.current.at < 450
    ) {
      return;
    }
    procClickGuardRef.current = { key, at: now };
    const seq = ++procReqSeqRef.current;
    if (procActiveKeyRef.current !== key) {
      procActiveKeyRef.current = key;
      setProcWsData(null);
    }
    setPoOpenId(null);
    setProcWs({ kind, id });
    setProcWsLoading(true);
    setProcWsError(null);
    try {
      const ws =
        kind === 'bill'
          ? await commercialApi.getBillWorkspace(id)
          : kind === 'grn'
          ? await commercialApi.getGoodsReceiptWorkspace(id)
          : kind === 'payment'
          ? await commercialApi.getBillPaymentWorkspace(id)
          : kind === 'requisition'
          ? await commercialApi.getPurchaseRequisitionWorkspace(id)
          : await commercialApi.getVendorCreditWorkspace(id);
      if (seq === procReqSeqRef.current) {
        setProcWsData(ws);
      }
    } catch (err: any) {
      if (seq === procReqSeqRef.current) {
        setProcWsError(err?.message || 'Failed to load document workspace');
      }
    } finally {
      if (seq === procReqSeqRef.current) {
        setProcWsLoading(false);
      }
    }
  }, []);

  const closeProcWorkspace = useCallback(() => {
    procReqSeqRef.current += 1;
    procActiveKeyRef.current = null;
    setProcWs(null);
    setProcWsData(null);
    setProcWsError(null);
    setProcWsLoading(false);
  }, []);
  const [highlightedBillId, setHighlightedBillId] = useState<number | null>(null);
  const [highlightedPoId, setHighlightedPoId] = useState<number | null>(null);
  const [highlightedReqId, setHighlightedReqId] = useState<number | null>(null);
  const [highlightedGrnId, setHighlightedGrnId] = useState<number | null>(null);
  const [highlightedBillPaymentId, setHighlightedBillPaymentId] = useState<number | null>(null);
  const [highlightedVcId, setHighlightedVcId] = useState<number | null>(null);
  const pendingBillTargetRef = React.useRef<BillOpenTarget | null>(null);
  const [billContextMenu, setBillContextMenu] = useState<{
    point: { x: number; y: number };
    kind: 'bill' | 'billPayment';
    record: any;
    resolved: ResolvedAdvancedAction<any>[];
    ctx: ActionEligibilityContext<any>;
  } | null>(null);
  const { options: fxOptions, baseCurrency, rateFor: fxRateFor } = useFxRates();

  const [activeTab, setActiveTab] = useState<PurchasingTab>(() => {
    if (lockedTab) return lockedTab;
    const pending = consumePendingViewTabTarget('bills');
    const urlQuery = typeof window !== 'undefined' ? parseWorkspaceLocation(window.location)?.query : undefined;
    const reqTab = pending?.tab ?? urlQuery?.tab;
    if (
      reqTab === 'bills' ||
      reqTab === 'purchaseOrders' ||
      reqTab === 'replenishment' ||
      reqTab === 'requisitions' ||
      reqTab === 'goodsReceipts' ||
      reqTab === 'payments' ||
      reqTab === 'vendorCredits'
    ) {
      return reqTab;
    }
    return 'bills';
  });
  const effectiveTab: PurchasingTab = lockedTab ?? activeTab;

  const [billFilter, setBillFilter] = useState<'open' | 'all' | 'paid' | 'voided'>(() => {
    const pending = consumePendingViewTabTarget('bills');
    const urlQuery = typeof window !== 'undefined' ? parseWorkspaceLocation(window.location)?.query : undefined;
    const reqFilter = pending?.filter ?? urlQuery?.filter;
    if (reqFilter === 'open' || reqFilter === 'all' || reqFilter === 'paid' || reqFilter === 'voided') {
      return reqFilter;
    }
    return 'open';
  });

  useEffect(() => {
    const onTab = (e: Event) => {
      if (lockedTab) return;
      const detail = (e as CustomEvent<ViewTabTarget>).detail;
      if (!detail || detail.view !== 'bills') return;
      if (
        detail.tab === 'bills' ||
        detail.tab === 'purchaseOrders' ||
        detail.tab === 'replenishment' ||
        detail.tab === 'requisitions' ||
        detail.tab === 'goodsReceipts' ||
        detail.tab === 'payments' ||
        detail.tab === 'vendorCredits'
      ) {
        setActiveTab(detail.tab);
      }
      if (detail.filter === 'open' || detail.filter === 'all' || detail.filter === 'paid' || detail.filter === 'voided') {
        setBillFilter(detail.filter);
      }
    };
    window.addEventListener(OPEN_VIEW_TAB_EVENT, onTab);
    return () => window.removeEventListener(OPEN_VIEW_TAB_EVENT, onTab);
  }, [lockedTab]);

  const [searchQuery, setSearchQuery] = useState('');
  const [billSortField, setBillSortField] = useState<'billNumber' | 'date' | 'dueDate' | 'total' | 'balanceDue'>('date');
  const [billSortDir, setBillSortDir] = useState<'asc' | 'desc'>('desc');
  const [poSearch, setPoSearch] = useState('');
  const [poStatusFilter, setPoStatusFilter] = useState<'all' | 'draft' | 'open' | 'partial' | 'received' | 'closed' | 'cancelled'>('all');
  const [poSort, setPoSort] = useState<'date_desc' | 'date_asc' | 'total_desc' | 'number_asc'>('date_desc');
  const [reqSearch, setReqSearch] = useState('');
  const [reqStatusFilter, setReqStatusFilter] = useState<'all' | 'draft' | 'submitted' | 'approved' | 'converted'>('all');
  const [grSearch, setGrSearch] = useState('');
  const [grSort, setGrSort] = useState<'date_desc' | 'date_asc' | 'number_asc'>('date_desc');
  const [bpSearch, setBpSearch] = useState('');
  const [bpSort, setBpSort] = useState<'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc' | 'number_asc'>('date_desc');
  const [vcSearch, setVcSearch] = useState('');
  const [vcSort, setVcSort] = useState<'date_desc' | 'date_asc' | 'total_desc' | 'total_asc'>('date_desc');
  interface BillsViewCache {
    bills: ApiBill[];
    purchaseOrders: ApiPurchaseOrder[];
    billPayments: any[];
    vendorCredits: any[];
    requisitions: any[];
    goodsReceipts: any[];
    printingJobs: ApiPrintingJob[];
    vendors: ApiVendor[];
    inventoryItems: any[];
    accounts: ApiAccount[];
    replenishmentBadge: number;
  }

  const initialBillsCache = useMemo(
    () => getViewCache<BillsViewCache>('bills:ledger', activeCompany?.id),
    [activeCompany?.id]
  );

  const [loading, setLoading] = useState(() => !initialBillsCache);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [poPage, setPoPage] = useState(1);
  const [reqPage, setReqPage] = useState(1);
  const [grPage, setGrPage] = useState(1);
  const [bpPage, setBpPage] = useState(1);
  const [vcPage, setVcPage] = useState(1);

  const [bills, setBills] = useState<ApiBill[]>(() => initialBillsCache?.bills ?? []);
  const [purchaseOrders, setPurchaseOrders] = useState<ApiPurchaseOrder[]>(
    () => initialBillsCache?.purchaseOrders ?? []
  );
  const [billPayments, setBillPayments] = useState<any[]>(() => initialBillsCache?.billPayments ?? []);
  const [vendorCredits, setVendorCredits] = useState<any[]>(() => initialBillsCache?.vendorCredits ?? []);
  const [requisitions, setRequisitions] = useState<any[]>(() => initialBillsCache?.requisitions ?? []);
  const [goodsReceipts, setGoodsReceipts] = useState<any[]>(() => initialBillsCache?.goodsReceipts ?? []);
  const [printingJobs, setPrintingJobs] = useState<ApiPrintingJob[]>(() => initialBillsCache?.printingJobs ?? []);
  const [shortfallJobId, setShortfallJobId] = useState<number | ''>('');
  const [vendors, setVendors] = useState<ApiVendor[]>(() => initialBillsCache?.vendors ?? []);
  const [inventoryItems, setInventoryItems] = useState<any[]>(() => initialBillsCache?.inventoryItems ?? []);
  const [accounts, setAccounts] = useState<ApiAccount[]>(() => initialBillsCache?.accounts ?? []);
  const [replenishmentBadge, setReplenishmentBadge] = useState<number>(
    () => initialBillsCache?.replenishmentBadge ?? 0
  );

  // Enter Bill Modal
  const [isBillModalOpen, setIsBillModalOpen] = useState(false);
  const [billVendorId, setBillVendorId] = useState<number>(0);
  const [billNumberInput, setBillNumberInput] = useState('');
  const [billNumberPreview, setBillNumberPreview] = useState('');
  const [billDate, setBillDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [billCurrency, setBillCurrency] = useState('MWK');
  const [billFxRate, setBillFxRate] = useState('1');
  const [billMemo, setBillMemo] = useState('');
  const [billLines, setBillLines] = useState<
    Array<{ itemId: string; accountId: number; description: string; quantity: string; unitCost: string; useTaxRate: string }>
  >([{ itemId: '', accountId: 0, description: '', quantity: '1', unitCost: '0', useTaxRate: '0' }]);

  // Purchase Order Modal
  const [isPoModalOpen, setIsPoModalOpen] = useState(false);

  // Pay Bill Modal
  const [isPayModalOpen, setIsPayModalOpen] = useState(false);
  const [payTargetBill, setPayTargetBill] = useState<ApiBill | null>(null);
  const [payTargetVendorId, setPayTargetVendorId] = useState<number>(0);

  // Purchase Requisition Modal
  const [isReqModalOpen, setIsReqModalOpen] = useState(false);
  const [reqVendorId, setReqVendorId] = useState<number>(0);
  const [reqItemId, setReqItemId] = useState('');
  const [reqDesc, setReqDesc] = useState('Raw material replenishment');
  const [reqQty, setReqQty] = useState('10');
  const [reqCost, setReqCost] = useState('0');
  const [reqNeededBy, setReqNeededBy] = useState('');
  const [reqNotes, setReqNotes] = useState('');
  const [convertTarget, setConvertTarget] = useState<any | null>(null);
  const [convertVendorId, setConvertVendorId] = useState<number>(0);

  // Goods Receipt Modal
  const [isGrModalOpen, setIsGrModalOpen] = useState(false);
  const [grPoId, setGrPoId] = useState<number>(0);
  const [grNotes, setGrNotes] = useState('');

  // Vendor Credit Modals
  const [isVcModalOpen, setIsVcModalOpen] = useState(false);
  const [vcVendorId, setVcVendorId] = useState<number>(0);
  const [vcDesc, setVcDesc] = useState('Damaged stock return credit');
  const [vcAmount, setVcAmount] = useState('0');
  const [applyVcTarget, setApplyVcTarget] = useState<any | null>(null);
  const [applyVcBillId, setApplyVcBillId] = useState<number>(0);
  const [applyVcAmt, setApplyVcAmt] = useState('');

  const [matchModalBill, setMatchModalBill] = useState<ApiBill | null>(null);
  const [isBatchPayModalOpen, setIsBatchPayModalOpen] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);

  const handleExportExcel = useCallback(async () => {
    setErrorMsg(null);
    setExportingExcel(true);
    try {
      await excelApi.exportEntity('bills');
      triggerShortcutNotice('Exported bills register to Excel (.xlsx).', 'success');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to export bills to Excel.');
    } finally {
      setExportingExcel(false);
    }
  }, [triggerShortcutNotice]);

  const loadData = useCallback(async () => {
    const cached = getViewCache<BillsViewCache>('bills:ledger', activeCompany?.id);
    if (!cached) {
      setLoading(true);
    }
    setErrorMsg(null);
    try {
      const [bList, poList, bpList, vcList, vList, invList, acctList, reqList, grList, jobList, replPlan] = await Promise.all([
        commercialApi.listBills(),
        commercialApi.listPurchaseOrders(),
        commercialApi.listBillPayments(),
        commercialApi.listVendorCredits(),
        commercialApi.listVendors(),
        commercialApi.listInventory(),
        accountingApi.listAccounts(),
        commercialApi.listRequisitions().catch(() => []),
        commercialApi.listGoodsReceipts().catch(() => []),
        printingApi.listJobs().catch(() => []),
        typeof commercialApi.getReplenishmentPlan === 'function'
          ? commercialApi.getReplenishmentPlan().catch(() => null)
          : Promise.resolve(null),
      ]);
      const badge = replPlan?.summary
        ? replPlan.summary.uncoveredActionableCount + replPlan.summary.pendingApprovalRunsCount
        : 0;
      setBills(bList);
      setPurchaseOrders(poList);
      setBillPayments(bpList);
      setVendorCredits(vcList);
      setRequisitions(reqList);
      setGoodsReceipts(grList);
      setPrintingJobs(jobList);
      setVendors(vList);
      setInventoryItems(invList);
      setAccounts(acctList);
      if (replPlan?.summary) {
        setReplenishmentBadge(badge);
      }
      setViewCache(
        'bills:ledger',
        {
          bills: bList,
          purchaseOrders: poList,
          billPayments: bpList,
          vendorCredits: vcList,
          requisitions: reqList,
          goodsReceipts: grList,
          printingJobs: jobList,
          vendors: vList,
          inventoryItems: invList,
          accounts: acctList,
          replenishmentBadge: badge,
        },
        activeCompany?.id
      );

      if (vList.length > 0 && !billVendorId) {
        setBillVendorId(vList[0].id);
        setPayTargetVendorId(vList[0].id);
        setVcVendorId(vList[0].id);
        setReqVendorId(vList[0].id);
        setConvertVendorId(vList[0].id);
      }
      const expAcct = acctList.find(a => (a.account_type === 'Expense' || a.account_type === 'CostOfGoodsSold') && a.is_active);
      if (expAcct) {
        setBillLines(prev => prev.map(l => (l.accountId === 0 ? { ...l, accountId: expAcct.id } : l)));
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to load purchasing ledger';
      setErrorMsg(msg);
      triggerShortcutNotice(msg, 'error', { actionLabel: 'Retry', onAction: () => { void loadData(); } });
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id, billVendorId, triggerShortcutNotice]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    const handler = () => loadData();
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, handler);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, handler);
  }, [loadData]);

  useEffect(() => {
    if (!isBillModalOpen) return;
    let cancelled = false;
    commercialApi
      .getNextNumber('bill')
      .then((res) => {
        if (!cancelled) setBillNumberPreview(res || '');
      })
      .catch(() => {
        if (!cancelled) setBillNumberPreview('');
      });
    return () => {
      cancelled = true;
    };
  }, [isBillModalOpen]);

  const scrollBillRowIntoView = useCallback((selector: string) => {
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        document.querySelector<HTMLElement>(selector)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    });
  }, []);

  const sortBillsList = useCallback(
    (list: ApiBill[]) =>
      [...list].sort((a, b) => {
        const mult = billSortDir === 'asc' ? 1 : -1;
        if (billSortField === 'total') return (a.total - b.total) * mult;
        if (billSortField === 'balanceDue') return (a.balanceDue - b.balanceDue) * mult;
        if (billSortField === 'billNumber') return a.billNumber.localeCompare(b.billNumber) * mult;
        if (billSortField === 'dueDate') return (a.dueDate || '').localeCompare(b.dueDate || '') * mult;
        return (a.billDate || '').localeCompare(b.billDate || '') * mult;
      }),
    [billSortDir, billSortField]
  );

  const toggleBillSort = (field: typeof billSortField) => {
    if (billSortField === field) {
      setBillSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setBillSortField(field);
      setBillSortDir(field === 'billNumber' ? 'asc' : 'desc');
    }
    setPage(1);
  };

  const applyBillOpenTarget = useCallback(
    (target: BillOpenTarget | null): boolean => {
      if (!target) return false;
      const isPoTarget = target.tab === 'purchaseOrders' || target.poId != null || Boolean(target.poNumber);
      const isBpTarget = target.tab === 'billPayments' || target.paymentId != null || Boolean(target.paymentNumber);
      const isVcTarget = target.tab === 'vendorCredits' || target.vendorCreditId != null || Boolean(target.creditNumber);
      const isReqTarget = target.tab === 'requisitions' || target.requisitionId != null || Boolean(target.requisitionNumber);
      const isGrTarget = target.tab === 'goodsReceipts' || target.goodsReceiptId != null || Boolean(target.receiptNumber);

      if (lockedTab) {
        if (lockedTab === 'purchaseOrders' && isPoTarget) {
          const po = purchaseOrders.find(
            (p) =>
              (target.poId != null && p.id === target.poId) ||
              (target.poNumber && String(p.poNumber).trim().toUpperCase() === String(target.poNumber).trim().toUpperCase())
          );
          if (!po) return false;
          setPoSearch('');
          setPoStatusFilter('all');
          setHighlightedPoId(po.id);
          scrollBillRowIntoView(`tr[data-record-id="po-${po.id}"]`);
          return true;
        }
        if (lockedTab === 'payments' && isBpTarget) {
          const bp = billPayments.find(
            (p) =>
              (target.paymentId != null && p.id === target.paymentId) ||
              (target.paymentNumber &&
                String(p.paymentNumber).trim().toUpperCase() === String(target.paymentNumber).trim().toUpperCase())
          );
          if (!bp) return false;
          setBpSearch('');
          setHighlightedBillPaymentId(bp.id);
          scrollBillRowIntoView(`tr[data-record-id="bill-payment-${bp.id}"]`);
          return true;
        }
        if (lockedTab === 'vendorCredits' && isVcTarget) {
          const vc = vendorCredits.find(
            (v) =>
              (target.vendorCreditId != null && v.id === target.vendorCreditId) ||
              (target.creditNumber &&
                String(v.creditNumber).trim().toUpperCase() === String(target.creditNumber).trim().toUpperCase())
          );
          if (!vc) return false;
          setVcSearch('');
          setHighlightedVcId(vc.id);
          scrollBillRowIntoView(`tr[data-record-id="vc-${vc.id}"]`);
          return true;
        }
        if (lockedTab === 'requisitions' && isReqTarget) {
          const req = requisitions.find(
            (r) =>
              (target.requisitionId != null && Number(r.id) === target.requisitionId) ||
              (target.requisitionNumber &&
                String(r.requisitionNumber).trim().toUpperCase() === String(target.requisitionNumber).trim().toUpperCase())
          );
          if (!req) return false;
          setReqSearch('');
          setReqStatusFilter('all');
          setHighlightedReqId(Number(req.id));
          scrollBillRowIntoView(`tr[data-record-id="req-${req.id}"]`);
          return true;
        }
        if (lockedTab === 'goodsReceipts' && isGrTarget) {
          const gr = goodsReceipts.find(
            (g) =>
              (target.goodsReceiptId != null && Number(g.id) === target.goodsReceiptId) ||
              (target.receiptNumber &&
                String(g.receiptNumber).trim().toUpperCase() === String(target.receiptNumber).trim().toUpperCase())
          );
          if (!gr) return false;
          setGrSearch('');
          setHighlightedGrnId(Number(gr.id));
          scrollBillRowIntoView(`tr[data-record-id="grn-${gr.id}"]`);
          return true;
        }
        return false;
      }

      if (isPoTarget) {
        if (setCurrentView) {
          openBillRecord({ ...target, tab: 'purchaseOrders' });
          setCurrentView('purchase-orders');
          return true;
        }
      }
      if (isBpTarget) {
        if (setCurrentView) {
          openBillRecord({ ...target, tab: 'billPayments' });
          setCurrentView('bill-payments');
          return true;
        }
      }
      if (isVcTarget) {
        if (setCurrentView) {
          openBillRecord({ ...target, tab: 'vendorCredits' });
          setCurrentView('vendor-credits');
          return true;
        }
      }
      if (isReqTarget) {
        if (setCurrentView) {
          openBillRecord({ ...target, tab: 'requisitions' });
          setCurrentView('requisitions');
          return true;
        }
      }
      if (isGrTarget) {
        if (setCurrentView) {
          openBillRecord({ ...target, tab: 'goodsReceipts' });
          setCurrentView('goods-receipts');
          return true;
        }
      }

      const bill = bills.find(
        (b) =>
          (target.billId != null && b.id === target.billId) ||
          (target.billNumber && String(b.billNumber).trim().toUpperCase() === String(target.billNumber).trim().toUpperCase())
      );
      if (!bill) return false;
      setActiveTab('bills');
      setSearchQuery('');
      setBillFilter('all');
      if (
        activeFinancialYear &&
        (bill.billDate < activeFinancialYear.startDate || bill.billDate > activeFinancialYear.endDate)
      ) {
        setActiveFinancialYearId?.('all');
      }
      const sorted = sortBillsList(bills);
      const idx = sorted.findIndex((b) => b.id === bill.id);
      if (idx >= 0) setPage(Math.floor(idx / pageSize) + 1);
      setHighlightedPoId(null);
      setHighlightedReqId(null);
      setHighlightedGrnId(null);
      setHighlightedBillPaymentId(null);
      setHighlightedVcId(null);
      setHighlightedBillId(bill.id);
      scrollBillRowIntoView(`[data-record-id="bill-${bill.id}"]`);
      return true;
    },
    [
      activeFinancialYear,
      billPayments,
      bills,
      goodsReceipts,
      lockedTab,
      pageSize,
      purchaseOrders,
      requisitions,
      scrollBillRowIntoView,
      setActiveFinancialYearId,
      setCurrentView,
      sortBillsList,
      vendorCredits,
    ]
  );

  useEffect(() => {
    const onOpen = (e: Event) => {
      const detailTarget = (e as CustomEvent<BillOpenTarget>).detail;
      if (!detailTarget) return;
      if (!applyBillOpenTarget(detailTarget)) pendingBillTargetRef.current = detailTarget;
      else pendingBillTargetRef.current = null;
    };
    window.addEventListener(OPEN_BILL_EVENT, onOpen);
    const pending = consumePendingBillTarget() || pendingBillTargetRef.current;
    if (pending) {
      if (applyBillOpenTarget(pending)) pendingBillTargetRef.current = null;
      else pendingBillTargetRef.current = pending;
    }
    return () => window.removeEventListener(OPEN_BILL_EVENT, onOpen);
  }, [applyBillOpenTarget]);

  const bankAccounts = accounts.filter(a => a.account_type === 'Bank' && a.is_active);
  const expenseAndAssetAccts = accounts.filter(
    a => ['Expense', 'CostOfGoodsSold', 'Inventory', 'OtherCurrentAsset', 'FixedAsset'].includes(a.account_type) && a.is_active
  );
  const stockableItems = inventoryItems.filter(it => it.item_type === 'raw_material' || it.item_type === 'stationery');

  const filteredBills = useMemo(() => {
    const q = searchQuery.toLowerCase();
    const list = bills.filter(b => {
      if (activeFinancialYear) {
        if (b.billDate < activeFinancialYear.startDate || b.billDate > activeFinancialYear.endDate) {
          return false;
        }
      }
      const matches =
        !q ||
        b.billNumber.toLowerCase().includes(q) ||
        b.vendorName.toLowerCase().includes(q) ||
        (b.memo && b.memo.toLowerCase().includes(q));
      if (!matches) return false;
      if (billFilter === 'open') return b.status !== 'voided' && b.balanceDue > 0;
      if (billFilter === 'paid') return b.status !== 'voided' && b.balanceDue === 0;
      if (billFilter === 'voided') return b.status === 'voided';
      return true;
    });
    return sortBillsList(list);
  }, [activeFinancialYear, billFilter, bills, searchQuery, sortBillsList]);

  const pagedBills = pageSlice(filteredBills, page, pageSize);

  const filteredPurchaseOrders = useMemo(() => {
    const q = poSearch.trim().toLowerCase();
    const list = purchaseOrders.filter(po => {
      if (poStatusFilter !== 'all' && po.status !== poStatusFilter) return false;
      if (!q) return true;
      return (
        po.poNumber.toLowerCase().includes(q) ||
        po.vendorName.toLowerCase().includes(q) ||
        (po.notes && po.notes.toLowerCase().includes(q))
      );
    });
    return [...list].sort((a, b) => {
      if (poSort === 'date_asc') return (a.poDate || '').localeCompare(b.poDate || '');
      if (poSort === 'total_desc') return b.total - a.total;
      if (poSort === 'number_asc') return a.poNumber.localeCompare(b.poNumber);
      return (b.poDate || '').localeCompare(a.poDate || '');
    });
  }, [poSearch, poSort, poStatusFilter, purchaseOrders]);
  const pagedPurchaseOrders = pageSlice(filteredPurchaseOrders, poPage, pageSize);

  const filteredRequisitions = useMemo(() => {
    const q = reqSearch.trim().toLowerCase();
    return requisitions.filter((req: any) => {
      if (reqStatusFilter !== 'all' && String(req.status) !== reqStatusFilter) return false;
      if (!q) return true;
      const lineText = (req.lines || []).map((l: any) => l.description || '').join(' ').toLowerCase();
      return (
        String(req.requisitionNumber || '').toLowerCase().includes(q) ||
        String(req.demandSource || '').toLowerCase().includes(q) ||
        lineText.includes(q)
      );
    });
  }, [reqSearch, reqStatusFilter, requisitions]);
  const pagedRequisitions = pageSlice(filteredRequisitions, reqPage, pageSize);

  const filteredGoodsReceipts = useMemo(() => {
    const q = grSearch.trim().toLowerCase();
    const list = goodsReceipts.filter((gr: any) => {
      if (!q) return true;
      const lineText = (gr.lines || []).map((l: any) => l.description || '').join(' ').toLowerCase();
      return (
        String(gr.receiptNumber || '').toLowerCase().includes(q) ||
        String(gr.poNumber || '').toLowerCase().includes(q) ||
        String(gr.vendorName || '').toLowerCase().includes(q) ||
        lineText.includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (grSort === 'date_asc') return String(a.receiptDate || '').localeCompare(String(b.receiptDate || ''));
      if (grSort === 'number_asc') return String(a.receiptNumber || '').localeCompare(String(b.receiptNumber || ''));
      return String(b.receiptDate || '').localeCompare(String(a.receiptDate || ''));
    });
  }, [goodsReceipts, grSearch, grSort]);
  const pagedGoodsReceipts = pageSlice(filteredGoodsReceipts, grPage, pageSize);

  const filteredBillPayments = useMemo(() => {
    const q = bpSearch.trim().toLowerCase();
    const list = billPayments.filter(bp => {
      if (!q) return true;
      return (
        String(bp.paymentNumber || '').toLowerCase().includes(q) ||
        String(bp.vendorName || '').toLowerCase().includes(q) ||
        String(bp.paymentMethod || '').toLowerCase().includes(q) ||
        String(bp.referenceNumber || bp.checkNumber || '').toLowerCase().includes(q) ||
        String(bp.bankAccountName || '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (bpSort === 'date_asc') return String(a.paymentDate || '').localeCompare(String(b.paymentDate || ''));
      if (bpSort === 'amount_desc') return Number(b.amount || 0) - Number(a.amount || 0);
      if (bpSort === 'amount_asc') return Number(a.amount || 0) - Number(b.amount || 0);
      if (bpSort === 'number_asc') return String(a.paymentNumber || '').localeCompare(String(b.paymentNumber || ''));
      return String(b.paymentDate || '').localeCompare(String(a.paymentDate || ''));
    });
  }, [billPayments, bpSearch, bpSort]);
  const pagedBillPayments = pageSlice(filteredBillPayments, bpPage, pageSize);

  const filteredVendorCredits = useMemo(() => {
    const q = vcSearch.trim().toLowerCase();
    const list = vendorCredits.filter(vc => {
      if (!q) return true;
      return (
        String(vc.creditNumber || '').toLowerCase().includes(q) ||
        String(vc.vendorName || '').toLowerCase().includes(q) ||
        String(vc.status || '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (vcSort === 'date_asc') return String(a.creditDate || '').localeCompare(String(b.creditDate || ''));
      if (vcSort === 'total_desc') return Number(b.total || 0) - Number(a.total || 0);
      if (vcSort === 'total_asc') return Number(a.total || 0) - Number(b.total || 0);
      return String(b.creditDate || '').localeCompare(String(a.creditDate || ''));
    });
  }, [vcSearch, vcSort, vendorCredits]);
  const pagedVendorCredits = pageSlice(filteredVendorCredits, vcPage, pageSize);

  const totalAp = bills.filter(b => b.status !== 'voided' && b.balanceDue > 0).reduce((s, b) => s + b.balanceDue, 0);

  /**
   * The KPI strip is derived from the purchasing load, so it may only be shown
   * as current when that load succeeded. A failed load must not render K0/0
   * counts as though they were real, and a failed refresh must mark the
   * retained figures as stale.
   */
  const purchasingFigureState = resolveFinancialFigureState({
    loading,
    error: errorMsg,
    hasData: bills.length > 0 || purchaseOrders.length > 0 || vendors.length > 0,
  });

  const buildBillActionContext = (bill: ApiBill, pendingId?: string | null): ActionEligibilityContext<ApiBill> => ({
    authenticated,
    permissions,
    role: activeCompany?.role || null,
    companyId: activeCompany?.id ?? null,
    moduleKey: 'bills',
    entityType: 'bill',
    record: bill,
    recordStatus: bill.status,
    pendingActionIds: pendingId ? [pendingId] : [],
  });

  const buildBillActionDefinitions = (bill: ApiBill): AdvancedActionDefinition<ApiBill>[] => {
    const canPay = bill.status !== 'voided' && bill.balanceDue > 0;
    const canVoid = bill.status !== 'voided' && bill.amountPaid === 0;
    return [
      ...(canWrite && canPay
        ? [
            {
              id: 'bill.pay',
              label: 'Pay Bill',
              icon: <DollarSign className="w-3.5 h-3.5 text-emerald-600" />,
              group: 'process',
              groupLabel: 'Payments',
              requiredPermission: 'bills:write',
              execute: async () => { openPayModalForBill(bill); },
            } as AdvancedActionDefinition<ApiBill>,
          ]
        : []),
      ...(canWrite && canVoid
        ? [
            {
              id: 'bill.void',
              label: 'Void Bill (Reverse GL)',
              icon: <Ban className="w-3.5 h-3.5 text-rose-600" />,
              group: 'danger',
              groupLabel: 'Sensitive operations',
              destructive: true,
              risk: 'destructive' as const,
              requiredPermission: 'bills:write',
              confirmation: {
                title: `Void ${bill.billNumber}`,
                message: 'Void this bill and reverse its GL impact using the authorized workflow.',
                confirmLabel: 'Void Bill',
                destructive: true,
              },
              idempotency: 'recommended' as const,
              execute: async (_ctx, helpers) => {
                try {
                  await commercialApi.voidBill(bill.id, helpers.reason || 'Voided from AP ledger');
                  triggerShortcutNotice(`Voided Bill ${bill.billNumber}`);
                  await loadData();
                } catch (err: any) {
                  setErrorMsg(err?.message);
                  throw err;
                }
              },
            } as AdvancedActionDefinition<ApiBill>,
          ]
        : []),
      {
        id: 'bill.inspect-match',
        label: bill.matchStatus === 'variance_held' ? 'Inspect Match (Variance)' : 'Inspect 3-Way Match',
        icon: <ClipboardList className="w-3.5 h-3.5 text-blue-600" />,
        group: 'process',
        groupLabel: 'AP Controls',
        requiredPermission: 'bills:read',
        isVisible: () => bill.status !== 'voided',
        execute: async () => { setMatchModalBill(bill); },
      },
      ...(canWrite && bill.matchStatus === 'variance_held'
        ? [
            {
              id: 'bill.approve-match-override',
              label: 'Approve Match Override',
              icon: <CheckCircle2 className="w-3.5 h-3.5 text-amber-600" />,
              group: 'process',
              groupLabel: 'AP Controls',
              requiredPermission: 'bills:write',
              confirmation: {
                title: `Approve match override for ${bill.billNumber}`,
                message: 'Approve the three-way match variance override. A reason is required for audit.',
                confirmLabel: 'Approve Override',
                requireReason: true,
                reasonLabel: 'Override reason',
              },
              execute: async (_ctx, helpers) => {
                try {
                  await commercialApi.approveBillMatchOverride(bill.id, helpers.reason || 'Approved override');
                  triggerShortcutNotice(`Approved match override for ${bill.billNumber}`);
                  await loadData();
                } catch (err: any) {
                  setErrorMsg(err?.message || 'Failed to approve match override');
                  throw err;
                }
              },
            } as AdvancedActionDefinition<ApiBill>,
          ]
        : []),
      ...(canWrite && bill.status !== 'voided'
        ? [
            {
              id: 'bill.payment-hold',
              label: bill.paymentHold ? 'Release Payment Hold' : 'Place Payment Hold',
              icon: <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />,
              group: 'process',
              groupLabel: 'AP Controls',
              requiredPermission: 'bills:write',
              confirmation: bill.paymentHold
                ? {
                    title: `Release payment hold for ${bill.billNumber}`,
                    message: 'This bill will become eligible for batch payment runs again.',
                    confirmLabel: 'Release Hold',
                  }
                : {
                    title: `Place payment hold on ${bill.billNumber}`,
                    message: 'Held bills are excluded from batch disbursement. Provide a reason.',
                    confirmLabel: 'Place Hold',
                    requireReason: true,
                    reasonLabel: 'Hold reason',
                  },
              execute: async (_ctx, helpers) => {
                try {
                  await commercialApi.setBillPaymentHold(bill.id, !bill.paymentHold, helpers.reason);
                  triggerShortcutNotice(`${bill.paymentHold ? 'Released' : 'Placed'} payment hold for ${bill.billNumber}`);
                  await loadData();
                } catch (err: any) {
                  setErrorMsg(err?.message || 'Failed to update payment hold');
                  throw err;
                }
              },
            } as AdvancedActionDefinition<ApiBill>,
          ]
        : []),
      {
        id: 'bill.copy-number',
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
  };

  const buildBillPaymentContext = (bp: any): ActionEligibilityContext<any> => ({
    authenticated,
    permissions,
    role: activeCompany?.role || null,
    companyId: activeCompany?.id ?? null,
    moduleKey: 'bills',
    entityType: 'bill_payment',
    record: bp,
    recordStatus: bp.isVoided ? 'voided' : 'posted',
  });

  const buildBillPaymentActions = (bp: any): AdvancedActionDefinition<any>[] => {
    const defs: AdvancedActionDefinition<any>[] = [
      {
        id: 'bp.view',
        label: 'View Payment',
        icon: <Eye className="w-3.5 h-3.5" />,
        group: 'view',
        groupLabel: 'Payment',
        requiredPermission: 'bills:read',
        execute: async () => setDetailBillPayment(bp),
      },
      {
        id: 'bp.copy',
        label: 'Copy Payment #',
        icon: <Copy className="w-3.5 h-3.5" />,
        group: 'admin',
        groupLabel: 'Other',
        requiredPermission: 'bills:read',
        execute: async () => {
          await navigator.clipboard?.writeText(bp.paymentNumber);
          triggerShortcutNotice(`Copied ${bp.paymentNumber}`);
        },
      },
    ];
    if (canWrite && !bp.isVoided) {
      defs.push({
        id: 'bp.void',
        label: 'Void Payment (Reverse GL)',
        icon: <Ban className="w-3.5 h-3.5 text-rose-600" />,
        group: 'danger',
        groupLabel: 'Sensitive operations',
        destructive: true,
        risk: 'destructive',
        requiredPermission: 'bills:write',
        confirmation: {
          title: `Void ${bp.paymentNumber}`,
          message: 'Void this supplier payment and reverse its GL impact?',
          confirmLabel: 'Void',
          destructive: true,
          requireReason: true,
          reasonLabel: 'Void reason',
        },
        execute: async (_ctx, helpers) => {
          try {
            await commercialApi.voidBillPayment(bp.id, helpers.reason || 'Voided by user');
            triggerShortcutNotice(`Voided ${bp.paymentNumber} & reversed GL`);
            await loadData();
          } catch (err: any) {
            setErrorMsg(err?.message);
            throw err;
          }
        },
      });
    }
    return defs;
  };

  const renderBillPaymentActions = (bp: any) => {
    const defs = buildBillPaymentActions(bp);
    const ctx = buildBillPaymentContext(bp);
    const resolved = resolveActions(defs, ctx);
    if (resolved.length === 0) return null;
    return (
      <TransactionActionMenu<any>
        label={`Actions for ${bp.paymentNumber}`}
        actions={resolved}
        executionContext={ctx}
        idempotencyRecordKey={bp.id}
        notify={(m, t) => triggerShortcutNotice(m, t)}
        onExecuteAction={async (action) => {
          const def = action.definition;
          if (def.confirmation) {
            const conf = typeof def.confirmation === 'function' ? def.confirmation(ctx, def) : def.confirmation;
            if (conf) {
              const res = await confirmActionModal(conf);
              if (!res.confirmed) return;
              if (typeof def.execute === 'function') {
                await def.execute(ctx, { notify: (m, t) => triggerShortcutNotice(m, t), reason: res.reason });
              }
              return;
            }
          }
          if (typeof def.execute === 'function') {
            await def.execute(ctx, { notify: (m, t) => triggerShortcutNotice(m, t) });
          }
        }}
      />
    );
  };

  const renderBillActions = (bill: ApiBill) => {
    const defs = buildBillActionDefinitions(bill);
    const ctx = buildBillActionContext(bill, null);
    const resolved = resolveActions(defs, ctx);
    if (resolved.length === 0) return null;
    return (
      <TransactionActionMenu<ApiBill>
        label={`Actions for ${bill.billNumber}`}
        actions={resolved}
        executionContext={ctx}
        idempotencyRecordKey={bill.id}
        notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
        onExecuteAction={async (action) => {
          const def = action.definition;
          // handle confirmation for void / sensitive operations
          if (def.confirmation) {
            const conf = typeof def.confirmation === 'function' ? def.confirmation(ctx, def) : def.confirmation;
            if (conf) {
              const res = await confirmActionModal(conf);
              if (!res.confirmed) return;
              if (typeof def.execute === 'function') {
                await def.execute(ctx, { notify: (m, t) => triggerShortcutNotice(m, t), reason: res.reason });
              }
              return;
            }
          }
          if (typeof def.execute === 'function') {
            await def.execute(ctx, { notify: (m, t) => triggerShortcutNotice(m, t) });
          }
        }}
      />
    );
  };

  const handleBillSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await commercialApi.createBill({
        vendorId: billVendorId,
        billNumber: billNumberInput.trim() || undefined,
        billDate,
        currencyCode: billCurrency,
        exchangeRate: billCurrency === baseCurrency ? 1 : Number(billFxRate || 1),
        memo: billMemo || undefined,
        lines: billLines.map(l => ({
          itemId: l.itemId ? Number(l.itemId) : undefined,
          accountId: l.accountId || undefined,
          description: l.description.trim() || 'Supplier Purchase',
          quantity: l.quantity || '1',
          unitCost: l.unitCost || '0',
          useTaxRate: l.useTaxRate || '0',
        })),
      });
      if ((res as any).approvalRequired) {
        triggerShortcutNotice((res as any).message || 'Bill requires approval before posting.');
        setIsBillModalOpen(false);
        await loadData();
        return;
      }
      const vendorName = vendors.find(v => v.id === billVendorId)?.companyName || '—';
      const billTotalVal = billLines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unitCost) || 0) * (1 + (Number(l.useTaxRate) || 0) / 100), 0);
      triggerShortcutNotice(`Posted Bill ${res.billNumber} to Accounts Payable & GL`);
      showTransactionSuccess?.({
        title: 'Vendor Bill Posted Successfully',
        subtitle: 'Recorded in Accounts Payable & General Ledger.',
        documentType: 'Supplier Bill',
        documentNumber: res.billNumber,
        amountLabel: formatCurrency(Number((res as any).total) || billTotalVal, billCurrency),
        statusLabel: 'Posted',
        details: [
          { label: 'Supplier', value: vendorName, emphasis: true },
          { label: 'Bill Date', value: billDate, mono: true },
          { label: 'Line Items', value: `${billLines.length} line${billLines.length === 1 ? '' : 's'}` },
          ...(billMemo ? [{ label: 'Memo', value: billMemo }] : []),
        ],
      });
      setIsBillModalOpen(false);
      setBillNumberInput('');
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to post bill');
    } finally {
      setBusy(false);
    }
  };

  const openPayModalForBill = (bill?: ApiBill) => {
    setPayTargetBill(bill ?? null);
    setPayTargetVendorId(bill ? bill.vendorId : 0);
    setIsPayModalOpen(true);
  };

  const handleCreateVc = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const vc = await commercialApi.createVendorCredit({
        vendorId: vcVendorId,
        lines: [{ description: vcDesc, quantity: '1', rate: vcAmount }],
      });
      triggerShortcutNotice(`Posted Vendor Credit ${vc.creditNumber}`);
      setIsVcModalOpen(false);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Vendor credit failed');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyVc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!applyVcTarget || !applyVcBillId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await commercialApi.applyVendorCredit(applyVcTarget.id, { billId: applyVcBillId, amount: applyVcAmt });
      triggerShortcutNotice(`Applied Vendor Credit ${applyVcTarget.creditNumber}`);
      setApplyVcTarget(null);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to apply vendor credit');
    } finally {
      setBusy(false);
    }
  };

  const handleRequisitionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const req = await commercialApi.createRequisition({
        reqDate: new Date().toISOString().slice(0, 10),
        neededByDate: reqNeededBy || null,
        demandSource: 'manual',
        notes: reqNotes || null,
        lines: [
          {
            itemId: reqItemId ? Number(reqItemId) : null,
            preferredVendorId: reqVendorId || null,
            description: reqDesc.trim() || 'Material purchase',
            quantity: reqQty || '1',
            estimatedUnitCost: reqCost || '0',
          },
        ],
      });
      triggerShortcutNotice(`Submitted Purchase Requisition ${req.requisitionNumber}`);
      setIsReqModalOpen(false);
      setReqNotes('');
      if (!lockedTab) setActiveTab('requisitions');
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to create requisition');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveRequisition = async (req: any) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await commercialApi.approveRequisition(req.id, 'Approved in purchasing workspace');
      triggerShortcutNotice(`Approved Requisition ${req.requisitionNumber}`);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to approve requisition');
    } finally {
      setBusy(false);
    }
  };

  const handleConvertRequisition = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!convertTarget || !convertVendorId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await commercialApi.convertRequisitionToPo(convertTarget.id, {
        vendorId: convertVendorId,
      });
      triggerShortcutNotice(
        `Converted ${convertTarget.requisitionNumber} -> ${res.purchaseOrder?.poNumber || 'Purchase Order'}`
      );
      setConvertTarget(null);
      if (!lockedTab) setActiveTab('purchaseOrders');
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to convert requisition');
    } finally {
      setBusy(false);
    }
  };

  const handleGoodsReceiptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!grPoId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await commercialApi.recordGoodsReceipt({
        purchaseOrderId: grPoId,
        receiptDate: new Date().toISOString().slice(0, 10),
        notes: grNotes || null,
      });
      triggerShortcutNotice(
        `Recorded goods receipt ${res.goodsReceipt?.receiptNumber || ''} (${res.poStatus || 'received'})`
      );
      setIsGrModalOpen(false);
      setGrNotes('');
      if (!lockedTab) setActiveTab('goodsReceipts');
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to record goods receipt');
    } finally {
      setBusy(false);
    }
  };

  if (poOpenId != null) {
    return (
      <PageShell>
        <PurchaseOrderDetailsWorkspace
          workspace={poWorkspace}
          loading={poWorkspaceLoading}
          error={poWorkspaceError}
          onBack={() => {
            setPoOpenId(null);
            setPoWorkspace(null);
            setPoWorkspaceError(null);
          }}
          onRefresh={() => void openPoWorkspace(poOpenId, true)}
          onPrintPreview={() => void openDocumentPreviewFor('purchase_order', poOpenId, 'Unable to load purchase order preview')}
          onRecordGoodsReceipt={async (id) => {
            setBusy(true);
            setErrorMsg(null);
            try {
              const res = await commercialApi.receivePurchaseOrder(id, {});
              triggerShortcutNotice(
                `Recorded receipt for PO${res.bill?.billNumber ? ` -> Bill ${res.bill.billNumber}` : ''}`
              );
              await loadData();
              await openPoWorkspace(id, true);
            } catch (err: any) {
              setErrorMsg(err?.message);
              triggerShortcutNotice(err?.message || 'Receive failed', 'error');
            } finally {
              setBusy(false);
            }
          }}
          onCreateSupplierBill={async (id) => {
            setBusy(true);
            setErrorMsg(null);
            try {
              const res = await commercialApi.createBillFromPurchaseOrder(id, {});
              triggerShortcutNotice(
                `Billed PO${res.bill?.billNumber ? ` -> Bill ${res.bill.billNumber}` : ''} (3-way match)`
              );
              await loadData();
              await openPoWorkspace(id, true);
            } catch (err: any) {
              setErrorMsg(err?.message);
              triggerShortcutNotice(err?.message || 'Could not bill this purchase order', 'error');
            } finally {
              setBusy(false);
            }
          }}
        />
      </PageShell>
    );
  }

  if (procWs != null) {
    return (
      <PageShell>
        {procWs.kind === 'bill' && (
          <BillDetailsWorkspace
            workspace={procWsData}
            loading={procWsLoading}
            error={procWsError}
            onBack={closeProcWorkspace}
            onRefresh={() => void openProcWorkspace('bill', procWs.id, true)}
            onRecordPayment={(billId) => {
              const found = bills.find((b) => b.id === billId);
              closeProcWorkspace();
              openPayModalForBill(found);
            }}
            onToggleHold={async (billId, hold) => {
              try {
                await commercialApi.setBillPaymentHold(billId, hold);
                triggerShortcutNotice(hold ? 'Bill placed on payment hold' : 'Payment hold released');
                await loadData();
                await openProcWorkspace('bill', billId, true);
              } catch (err: any) {
                triggerShortcutNotice(err?.message || 'Failed to update payment hold', 'error');
              }
            }}
            onVoidBill={async (billId) => {
              const ok = await confirmActionModal({
                title: 'Void Supplier Bill?',
                message:
                  'This posts a compensating reversal journal entry and marks the supplier bill voided. The original record remains immutable for audit.',
                confirmLabel: 'Void Bill',
                destructive: true,
              });
              if (!ok.confirmed) return;
              try {
                await commercialApi.voidBill(billId);
                triggerShortcutNotice('Supplier bill voided');
                await loadData();
                await openProcWorkspace('bill', billId, true);
              } catch (err: any) {
                triggerShortcutNotice(err?.message || 'Failed to void supplier bill', 'error');
              }
            }}
            onOpenPurchaseOrder={(poId) => {
              closeProcWorkspace();
              void openPoWorkspace(poId, true);
            }}
            onOpenGoodsReceipt={(grId) => void openProcWorkspace('grn', grId, true)}
            onOpenPayment={(pmtId) => void openProcWorkspace('payment', pmtId, true)}
            onOpenVendorCredit={(vcId) => void openProcWorkspace('vendorCredit', vcId, true)}
          />
        )}
        {procWs.kind === 'grn' && (
          <GoodsReceiptDetailsWorkspace
            workspace={procWsData}
            loading={procWsLoading}
            error={procWsError}
            onBack={closeProcWorkspace}
            onRefresh={() => void openProcWorkspace('grn', procWs.id, true)}
            onOpenPurchaseOrder={(poId) => {
              closeProcWorkspace();
              void openPoWorkspace(poId, true);
            }}
            onOpenBill={(billId) => void openProcWorkspace('bill', billId, true)}
          />
        )}
        {procWs.kind === 'payment' && (
          <SupplierPaymentDetailsWorkspace
            workspace={procWsData}
            loading={procWsLoading}
            error={procWsError}
            onBack={closeProcWorkspace}
            onRefresh={() => void openProcWorkspace('payment', procWs.id, true)}
            onVoidPayment={async (paymentId) => {
              const ok = await confirmActionModal({
                title: 'Void Supplier Payment?',
                message:
                  'This posts a compensating reversal journal entry and restores open balances on the allocated supplier bills.',
                confirmLabel: 'Void Payment',
                destructive: true,
              });
              if (!ok.confirmed) return;
              try {
                await commercialApi.voidBillPayment(paymentId);
                triggerShortcutNotice('Supplier payment voided & reversed');
                await loadData();
                await openProcWorkspace('payment', paymentId, true);
              } catch (err: any) {
                triggerShortcutNotice(err?.message || 'Failed to void supplier payment', 'error');
              }
            }}
            onOpenBill={(billId) => void openProcWorkspace('bill', billId, true)}
          />
        )}
        {procWs.kind === 'requisition' && (
          <RequisitionDetailsWorkspace
            workspace={procWsData}
            loading={procWsLoading}
            error={procWsError}
            onBack={closeProcWorkspace}
            onRefresh={() => void openProcWorkspace('requisition', procWs.id, true)}
            onApprove={async (reqId) => {
              const found = requisitions.find((r: any) => Number(r.id) === reqId);
              if (!found) return;
              await handleApproveRequisition(found);
              await openProcWorkspace('requisition', reqId, true);
            }}
            onConvertToPo={(reqId) => {
              const found = requisitions.find((r: any) => Number(r.id) === reqId);
              if (!found) return;
              const preferred =
                (found.lines || []).find((l: any) => l.preferredVendorId)?.preferredVendorId ||
                vendors[0]?.id ||
                0;
              closeProcWorkspace();
              setConvertVendorId(preferred);
              setConvertTarget(found);
            }}
            onOpenPurchaseOrder={(poId) => {
              closeProcWorkspace();
              void openPoWorkspace(poId, true);
            }}
          />
        )}
        {procWs.kind === 'vendorCredit' && (
          <VendorCreditDetailsWorkspace
            workspace={procWsData}
            loading={procWsLoading}
            error={procWsError}
            onBack={closeProcWorkspace}
            onRefresh={() => void openProcWorkspace('vendorCredit', procWs.id, true)}
            onApplyCredit={(vcId) => {
              const vc = vendorCredits.find((v) => v.id === vcId);
              if (!vc) return;
              const openB = bills.filter(
                (b) => b.vendorId === vc.vendorId && b.status !== 'voided' && b.balanceDue > 0
              );
              closeProcWorkspace();
              setApplyVcTarget(vc);
              setApplyVcBillId(openB[0]?.id || 0);
              setApplyVcAmt(String(Math.min(vc.remainingCredit, openB[0]?.balanceDue || vc.remainingCredit)));
            }}
            onOpenBill={(billId) => void openProcWorkspace('bill', billId, true)}
          />
        )}
      </PageShell>
    );
  }

  const getBillStatusBadge = (bill: ApiBill) => {
    if (bill.status === 'voided') {
      return (
        <StatusBadge tone="neutral" icon={<Ban className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
          Voided
        </StatusBadge>
      );
    }
    if (bill.status === 'paid' || bill.balanceDue === 0) {
      return (
        <StatusBadge tone="success" icon={<CheckCircle2 className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
          Paid
        </StatusBadge>
      );
    }
    if (bill.status === 'partial') {
      return (
        <StatusBadge tone="warning" icon={<Clock className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
          Partial
        </StatusBadge>
      );
    }
    return (
      <StatusBadge tone="info" icon={<Clock className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
        Open
      </StatusBadge>
    );
  };

  const getPoStatusBadge = (status: string) => {
    const s = String(status || '').toLowerCase();
    if (s === 'cancelled') {
      return (
        <StatusBadge tone="neutral" icon={<Ban className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
          Cancelled
        </StatusBadge>
      );
    }
    if (s === 'received' || s === 'billed' || s === 'closed') {
      return (
        <StatusBadge tone="success" icon={<CheckCircle2 className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
          {status}
        </StatusBadge>
      );
    }
    if (s === 'partial') {
      return (
        <StatusBadge tone="warning" icon={<Clock className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
          Partial
        </StatusBadge>
      );
    }
    if (s === 'draft') {
      return <StatusBadge tone="neutral">Draft</StatusBadge>;
    }
    return (
      <StatusBadge tone="info" icon={<Clock className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
        {status || 'Open'}
      </StatusBadge>
    );
  };

  const getReqStatusBadge = (status: string) => {
    const s = String(status || '').toLowerCase();
    if (s === 'approved') {
      return (
        <StatusBadge tone="success" icon={<CheckCircle2 className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
          Approved
        </StatusBadge>
      );
    }
    if (s === 'converted') {
      return (
        <StatusBadge tone="info" icon={<CheckCircle2 className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
          Converted
        </StatusBadge>
      );
    }
    if (s === 'rejected' || s === 'cancelled') {
      return (
        <StatusBadge tone="danger" icon={<Ban className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
          {status}
        </StatusBadge>
      );
    }
    return (
      <StatusBadge tone="warning" icon={<Clock className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
        {status || 'Pending'}
      </StatusBadge>
    );
  };

  const getVcStatusBadge = (vc: any) => {
    const s = String(vc.status || '').toLowerCase();
    if (s === 'voided') {
      return <StatusBadge tone="neutral">Voided</StatusBadge>;
    }
    if (s === 'open') {
      return <StatusBadge tone="info">Open</StatusBadge>;
    }
    return <StatusBadge tone="success">{vc.status}</StatusBadge>;
  };

  const headerMeta: Record<
    PurchasingTab,
    { title: string; subtitle: string; icon: React.ReactNode; actions?: React.ReactNode }
  > = {
    bills: {
      title: title ?? 'Bills & Accounts Payable (A/P)',
      subtitle:
        subtitle ??
        'Record supplier bills, inspect three-way match controls, and track outstanding accounts payable.',
      icon: <Receipt className="h-4 w-4" strokeWidth={1.75} />,
      actions: (
        <>
          <Button
            variant="secondary"
            size="sm"
            icon={exportingExcel ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            onClick={handleExportExcel}
            disabled={exportingExcel}
          >
            Export Excel
          </Button>
          {canWrite && (
            <>
              <Button variant="emerald" size="sm" icon={<DollarSign className="h-3.5 w-3.5" />} onClick={() => openPayModalForBill()}>
                Pay Bills
              </Button>
              <Button variant="secondary" size="sm" icon={<Banknote className="h-3.5 w-3.5" />} onClick={() => setIsBatchPayModalOpen(true)}>
                Batch Payment Run
              </Button>
              <Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setIsBillModalOpen(true)}>
                Enter Bill
              </Button>
            </>
          )}
        </>
      ),
    },
    purchaseOrders: {
      title: title ?? 'Purchase Orders',
      subtitle:
        subtitle ??
        'Issue supplier purchase orders, approve drafts, receive ordered stock, and bill via three-way match.',
      icon: <ClipboardList className="h-4 w-4" strokeWidth={1.75} />,
      actions: canWrite ? (
        <Button variant="primary" size="sm" icon={<FilePlus className="h-3.5 w-3.5" />} onClick={() => setIsPoModalOpen(true)}>
          New PO
        </Button>
      ) : undefined,
    },
    replenishment: {
      title: title ?? 'Auto-Replenish',
      subtitle:
        subtitle ??
        'Automated shortage forecasting, supplier ranking, replenishment approvals, and delivery tracking.',
      icon: <Layers className="h-4 w-4" strokeWidth={1.75} />,
    },
    requisitions: {
      title: title ?? 'Requisitions',
      subtitle:
        subtitle ??
        'Approval-gated material demand requests that convert into supplier purchase orders.',
      icon: <ClipboardList className="h-4 w-4" strokeWidth={1.75} />,
      actions: canWrite ? (
        <Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setIsReqModalOpen(true)}>
          New Requisition
        </Button>
      ) : undefined,
    },
    goodsReceipts: {
      title: title ?? 'Goods Receipts',
      subtitle:
        subtitle ??
        'Physical receipts recorded against open purchase orders; receiving stock does not post a supplier bill.',
      icon: <Package className="h-4 w-4" strokeWidth={1.75} />,
      actions: canWrite ? (
        <Button
          variant="emerald"
          size="sm"
          icon={<PackageCheck className="h-3.5 w-3.5" />}
          onClick={() => {
            const openPo = purchaseOrders.find(p => p.status !== 'closed' && p.status !== 'cancelled');
            setGrPoId(openPo?.id || 0);
            setIsGrModalOpen(true);
          }}
        >
          Record Receipt
        </Button>
      ) : undefined,
    },
    payments: {
      title: title ?? 'Bill Payments',
      subtitle:
        subtitle ??
        'Record supplier disbursements, execute batch check runs, and manage payment allocations.',
      icon: <Banknote className="h-4 w-4" strokeWidth={1.75} />,
      actions: canWrite ? (
        <>
          <Button variant="secondary" size="sm" icon={<Banknote className="h-3.5 w-3.5" />} onClick={() => setIsBatchPayModalOpen(true)}>
            Batch Payment Run
          </Button>
          <Button variant="emerald" size="sm" icon={<DollarSign className="h-3.5 w-3.5" />} onClick={() => openPayModalForBill()}>
            Pay Bills
          </Button>
        </>
      ) : undefined,
    },
    vendorCredits: {
      title: title ?? 'Vendor Credits',
      subtitle:
        subtitle ??
        'Record supplier credit memos for returns or allowances and apply credits against open vendor bills.',
      icon: <Receipt className="h-4 w-4" strokeWidth={1.75} />,
      actions: canWrite ? (
        <Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setIsVcModalOpen(true)}>
          New Vendor Credit
        </Button>
      ) : undefined,
    },
  };

  const activeHeader = headerMeta[effectiveTab];

  return (
    <PageShell>
      <PageHeader
        title={activeHeader.title}
        subtitle={activeHeader.subtitle}
        icon={activeHeader.icon}
        actions={activeHeader.actions}
      />

      {errorMsg && (
        <InlineAlert tone="error" onDismiss={() => setErrorMsg(null)}>
          {errorMsg}
        </InlineAlert>
      )}

      {/* KPI Cards */}
      <FinancialDataNotice
        state={purchasingFigureState}
        label="purchasing data"
        onRetry={loadData}
      />
      {effectiveTab === 'bills' && (purchasingFigureState === 'ready' || purchasingFigureState === 'stale') && (
        <div className="grid grid-cols-1 gap-4 min-[600px]:grid-cols-3">
          <MetricTile
            label="Total Outstanding A/P"
            value={formatCurrency(totalAp, currency)}
            tone="rose"
            icon={<Receipt className="h-4 w-4" />}
          />
          <MetricTile
            label="Open Purchase Orders"
            value={purchaseOrders.filter(p => p.status === 'open' || p.status === 'partial').length}
            tone="amber"
            icon={<Clock className="h-4 w-4" />}
          />
          <MetricTile
            label="Active Suppliers"
            value={vendors.length}
            tone="blue"
            icon={<Building2 className="h-4 w-4" />}
          />
        </div>
      )}

      <ContentReveal
        loading={loading && effectiveTab !== 'replenishment' && bills.length === 0 && purchaseOrders.length === 0 && vendors.length === 0}
        fallback={<LoadingState label="Loading accounts payable ledger..." rows={6} />}
        revealKey={effectiveTab}
      >
        <>
          {/* BILLS */}
          {effectiveTab === 'bills' && (
            <BillsTable
              rows={pagedBills}
              colSpan={9}
              emptyMessage={
                bills.length === 0
                  ? 'No supplier bills recorded yet.'
                  : 'No bills match the current filter.'
              }
              selectedId={detailBill?.id ?? null}
              highlightedId={highlightedBillId}
              recordIdPrefix="bill"
              isRowVoided={b => b.status === 'voided'}
              sortOptions={[
                { value: 'date', label: 'Bill date', defaultDir: 'desc' },
                { value: 'dueDate', label: 'Due date', defaultDir: 'asc' },
                { value: 'balanceDue', label: 'Balance due', defaultDir: 'desc' },
                { value: 'total', label: 'Total', defaultDir: 'desc' },
                { value: 'billNumber', label: 'Bill #', defaultDir: 'asc' },
              ]}
              sortKey={billSortField}
              sortDir={billSortDir}
              onSortChange={(key, dir) => {
                setBillSortField(key as typeof billSortField);
                setBillSortDir(dir);
              }}
              sortLabel="Sort bills"
              toolbar={
                <div className="register-toolbar flex-col min-[900px]:flex-row min-[900px]:items-center justify-between gap-3">
                  <span className="section-title min-w-0 truncate whitespace-nowrap">Supplier Bills</span>
                  <div className="flex w-full min-[900px]:w-auto min-w-0 flex-col min-[600px]:flex-row min-[600px]:flex-wrap min-[900px]:flex-nowrap items-stretch min-[600px]:items-center gap-2">
                    <div className="relative w-full min-[600px]:w-64 min-[600px]:min-w-44">
                      <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" strokeWidth={1.75} aria-hidden="true" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={e => {
                          setSearchQuery(e.target.value);
                          setPage(1);
                        }}
                        placeholder="Search bill #, vendor, memo..."
                        aria-label="Search bills"
                        className="app-input pl-9"
                      />
                    </div>
                    <div className="flex min-w-0 flex-wrap min-[900px]:flex-nowrap items-center gap-1.5 text-xs">
                    {(['open', 'all', 'paid', 'voided'] as const).map(f => (
                      <button
                        key={f}
                        type="button"
                        aria-pressed={billFilter === f}
                        onClick={() => {
                          setBillFilter(f);
                          setPage(1);
                        }}
                        className={`px-3 py-1 rounded-md border text-2xs font-semibold capitalize whitespace-nowrap shrink-0 transition-colors ${
                          billFilter === f
                            ? 'bg-brand-600 text-white border-brand-600'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                    {activeFinancialYear && (
                      <span className="ml-1 inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-2xs text-slate-500 dark:text-slate-400">
                        <span>
                          Period: <strong className="font-mono text-slate-700 dark:text-slate-200">{activeFinancialYear.code}</strong>
                        </span>
                        <button
                          type="button"
                          onClick={() => setActiveFinancialYearId?.('all')}
                          className="text-brand-600 hover:underline dark:text-brand-400 font-semibold"
                        >
                          Show all years
                        </button>
                      </span>
                    )}
                    </div>
                  </div>
                </div>
              }
              notify={(m, t) => triggerShortcutNotice(m, t)}
              exportName="bills-selection.csv"
              exportHeader={['Bill', 'Vendor', 'Bill Date', 'Due Date', 'Total', 'Paid', 'Balance Due', 'Status']}
              exportRows={(rows) =>
                rows.map((b) => [b.billNumber, b.vendorName, b.billDate, b.dueDate, b.total, b.amountPaid, b.balanceDue, b.status])
              }
              onRowClick={(bill) => {
                setHighlightedBillId(null);
                void openProcWorkspace('bill', bill.id);
              }}
              onRowContextMenu={(bill, pt) =>
                setBillContextMenu({
                  point: pt,
                  kind: 'bill',
                  record: bill,
                  resolved: resolveActions(buildBillActionDefinitions(bill), buildBillActionContext(bill, null)),
                  ctx: buildBillActionContext(bill, null),
                })
              }
              renderHeader={() => (
                <>
                  <th>
                    <button type="button" onClick={() => toggleBillSort('billNumber')} className="inline-flex items-center gap-1">
                      <span>BILL #</span> <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th>VENDOR</th>
                  <th>
                    <button type="button" onClick={() => toggleBillSort('date')} className="inline-flex items-center gap-1">
                      <span>BILL DATE</span> <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th>
                    <button type="button" onClick={() => toggleBillSort('dueDate')} className="inline-flex items-center gap-1">
                      <span>DUE DATE</span> <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="text-right">
                    <button type="button" onClick={() => toggleBillSort('total')} className="inline-flex items-center gap-1 ml-auto">
                      <span>TOTAL</span> <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="text-right">PAID</th>
                  <th className="text-right">
                    <button type="button" onClick={() => toggleBillSort('balanceDue')} className="inline-flex items-center gap-1 ml-auto">
                      <span>BALANCE DUE</span> <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="text-center">STATUS</th>
                  <th className="text-right">ACTIONS</th>
                </>
              )}
              renderMobileCard={(bill, { selected, onToggleSelect, isHighlighted, voided, onOpenSheet }) => {
                const isSettled = voided || bill.status === 'paid' || bill.balanceDue === 0;
                const billStatusLabel =
                  bill.status === 'voided'
                    ? 'Voided'
                    : bill.status === 'paid' || bill.balanceDue === 0
                      ? 'Paid'
                      : bill.status === 'partial'
                        ? 'Partial'
                        : 'Open';
                const statusToneClass =
                  bill.status === 'voided'
                    ? 'font-medium text-slate-500 dark:text-slate-400'
                    : bill.status === 'paid' || bill.balanceDue === 0
                      ? 'font-medium text-emerald-700 dark:text-emerald-400'
                      : bill.status === 'partial'
                        ? 'font-medium text-amber-700 dark:text-amber-400'
                        : 'font-medium text-brand-700 dark:text-brand-400';
                const dueShort = formatShortCardDate(bill.dueDate);
                const billDateShort = formatShortCardDate(bill.billDate);
                const dateLabel = isSettled
                  ? (billDateShort ? `Issued ${billDateShort}` : null)
                  : (dueShort ? `Due ${dueShort}` : billDateShort ? `Issued ${billDateShort}` : null);
                const displayAmount = isSettled ? bill.total : bill.balanceDue;

                return (
                  <ResponsiveTableCard
                    key={bill.id}
                    row={bill}
                    rowKey={bill.id}
                    recordId={`bill-${bill.id}`}
                    selected={selected}
                    highlighted={isHighlighted}
                    muted={voided}
                    onToggleSelect={onToggleSelect}
                    selectLabel={`Select row ${bill.id}`}
                    title={bill.vendorName}
                    amount={formatCurrency(displayAmount, currency)}
                    amountClassName={
                      voided
                        ? 'text-slate-500 dark:text-slate-400'
                        : isSettled
                          ? 'text-slate-700 dark:text-slate-200'
                          : 'text-slate-900 dark:text-slate-50'
                    }
                    status={<span className={statusToneClass}>{billStatusLabel}</span>}
                    meta={dateLabel}
                    details={{
                      title: bill.vendorName,
                      subtitle: bill.billNumber,
                      amount: formatCurrency(displayAmount, currency),
                      status: <span className={statusToneClass}>{billStatusLabel}</span>,
                      fields: [
                        { label: 'Bill #', value: bill.billNumber, mono: true },
                        ...(billDateShort ? [{ label: 'Bill date', value: billDateShort }] : []),
                        ...(dueShort ? [{ label: 'Due date', value: dueShort }] : []),
                        { label: 'Total', value: formatCurrency(bill.total, currency), mono: true },
                        { label: 'Paid', value: formatCurrency(bill.amountPaid, currency), mono: true },
                        { label: 'Balance due', value: formatCurrency(bill.balanceDue, currency), mono: true },
                      ],
                      actions: renderBillActions(bill) || undefined,
                      onOpenFull: () => {
                        setHighlightedBillId(null);
                        void openProcWorkspace('bill', bill.id);
                      },
                      openFullLabel: 'Open bill',
                    }}
                    onOpenSheet={onOpenSheet}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setBillContextMenu({
                        point: { x: e.clientX, y: e.clientY },
                        kind: 'bill',
                        record: bill,
                        resolved: resolveActions(buildBillActionDefinitions(bill), buildBillActionContext(bill, null)),
                        ctx: buildBillActionContext(bill, null),
                      });
                    }}
                  />
                );
              }}
              renderCells={(bill) => (
                <>
                  <td className={`${cellPad} whitespace-nowrap`}>
                    <RecordNumberLink
                      number={bill.billNumber}
                      title={`Inspect bill ${bill.billNumber}`}
                      onClick={() => {
                        setHighlightedBillId(null);
                        void openProcWorkspace('bill', bill.id);
                      }}
                    />
                    {bill.currencyCode !== baseCurrency && (
                      <span className="ml-1.5 text-2xs px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        {bill.currencyCode}
                      </span>
                    )}
                  </td>
                  <td className={`${cellPad} font-sans font-semibold text-slate-900 dark:text-white`}>{bill.vendorName}</td>
                  <td className={`${cellPad} text-slate-500 whitespace-nowrap`}>{bill.billDate}</td>
                  <td className={`${cellPad} text-slate-500 whitespace-nowrap`}>{bill.dueDate}</td>
                  <td className={`${cellPad} text-right font-bold text-slate-900 dark:text-white tabular-nums`}>{formatCurrency(bill.total, currency)}</td>
                  <td className={`${cellPad} text-right text-emerald-600 dark:text-emerald-400 tabular-nums`}>{formatCurrency(bill.amountPaid, currency)}</td>
                  <td className={`${cellPad} text-right font-bold text-rose-600 dark:text-rose-400 tabular-nums`}>{formatCurrency(bill.balanceDue, currency)}</td>
                  <td className={`${cellPad} text-center font-sans`}>{getBillStatusBadge(bill)}</td>
                  <td className={`${cellPad} text-right font-sans`} onClick={e => e.stopPropagation()}>{renderBillActions(bill)}</td>
                </>
              )}
              footer={
                <Pagination
                  page={page}
                  pageSize={pageSize}
                  total={filteredBills.length}
                  onPageChange={setPage}
                  onPageSizeChange={size => {
                    setPageSize(size);
                    setPage(1);
                  }}
                  label="bills"
                />
              }
            />
          )}

          {/* PURCHASE ORDERS */}
          {effectiveTab === 'purchaseOrders' && (
            <BillsTable
              rows={pagedPurchaseOrders}
              colSpan={7}
              emptyMessage={
                purchaseOrders.length === 0
                  ? 'No purchase orders created.'
                  : 'No purchase orders match your search.'
              }
              selectedId={detailPo?.id ?? null}
              highlightedId={highlightedPoId}
              recordIdPrefix="po"
              isRowVoided={po => po.status === 'cancelled'}
              notify={(m, t) => triggerShortcutNotice(m, t)}
              exportName="purchase-orders-selection.csv"
              exportHeader={['PO #', 'Vendor', 'PO Date', 'Expected Date', 'Total', 'Status']}
              exportRows={(rows) =>
                rows.map((po) => [po.poNumber, po.vendorName, po.poDate, po.expectedDate || '', po.total, po.status])
              }
              onRowClick={(po) => {
                setHighlightedPoId(null);
                void openPoWorkspace(po.id);
              }}
              toolbar={
                <div className="register-toolbar flex-col min-[900px]:flex-row min-[900px]:items-center justify-between gap-3">
                  <span className="section-title min-w-0 truncate whitespace-nowrap">Supplier Purchase Orders</span>
                  <div className="grid grid-cols-1 min-[600px]:flex w-full min-[900px]:w-auto min-w-0 min-[600px]:flex-wrap min-[900px]:flex-nowrap items-center gap-2">
                    <div className="relative w-full min-[600px]:w-64 min-[600px]:min-w-44">
                      <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" strokeWidth={1.75} aria-hidden="true" />
                      <input
                        type="text"
                        value={poSearch}
                        onChange={(e) => {
                          setPoSearch(e.target.value);
                          setPoPage(1);
                        }}
                        placeholder="Search PO # or vendor..."
                        aria-label="Search purchase orders"
                        className="app-input pl-9"
                      />
                    </div>
                    <div className="grid grid-cols-2 min-[600px]:flex items-center gap-2">
                      <div className="w-full min-[600px]:w-36 min-[600px]:min-w-24">
                        <select
                          aria-label="Filter purchase orders by status"
                          value={poStatusFilter}
                          onChange={(e) => {
                            setPoStatusFilter(e.target.value as typeof poStatusFilter);
                            setPoPage(1);
                          }}
                          className="app-input"
                        >
                          <option value="all">All Statuses</option>
                          <option value="draft">Draft</option>
                          <option value="open">Open</option>
                          <option value="partial">Partial</option>
                          <option value="received">Received</option>
                          <option value="closed">Closed</option>
                          <option value="cancelled">Cancelled</option>
                        </select>
                      </div>
                      <div className="w-full min-[600px]:w-44 min-[600px]:min-w-28">
                        <select
                          aria-label="Sort purchase orders"
                          value={poSort}
                          onChange={(e) => setPoSort(e.target.value as typeof poSort)}
                          className="app-input"
                        >
                          <option value="date_desc">Date (Newest)</option>
                          <option value="date_asc">Date (Oldest)</option>
                          <option value="total_desc">Total (High–Low)</option>
                          <option value="number_asc">PO # (A–Z)</option>
                        </select>
                      </div>
                    </div>
                    {canWrite && (
                      <Button
                        variant="primary"
                        size="sm"
                        className="shrink-0 w-full min-[600px]:w-auto"
                        onClick={() => setIsPoModalOpen(true)}
                        icon={<FilePlus className="w-3.5 h-3.5" />}
                      >
                        New PO
                      </Button>
                    )}
                  </div>
                </div>
              }
              renderHeader={() => (
                <>
                  <th>PO #</th>
                  <th>VENDOR</th>
                  <th>PO DATE</th>
                  <th>EXPECTED</th>
                  <th className="text-right">TOTAL</th>
                  <th className="text-center">STATUS</th>
                  <th className="text-right">ACTIONS</th>
                </>
              )}
              renderMobileCard={(po, { selected, onToggleSelect, isHighlighted, voided }) => {
                const poStatus = String(po.status || '').toLowerCase();
                const poStatusTone: CompactStatusTone =
                  poStatus === 'cancelled'
                    ? 'neutral'
                    : poStatus === 'received' || poStatus === 'billed' || poStatus === 'closed'
                      ? 'paid'
                      : poStatus === 'partial'
                        ? 'partial'
                        : poStatus === 'draft'
                          ? 'neutral'
                          : 'info';
                const poStatusLabel =
                  poStatus === 'cancelled'
                    ? 'Cancelled'
                    : poStatus === 'received' || poStatus === 'billed' || poStatus === 'closed'
                      ? po.status
                      : poStatus === 'partial'
                        ? 'Partial'
                        : poStatus === 'draft'
                          ? 'Draft'
                          : po.status || 'Open';
                const poAmountTone: CompactAmountTone = voided
                  ? 'paid'
                  : poStatus === 'received' || poStatus === 'billed' || poStatus === 'closed'
                    ? 'paid'
                    : poStatus === 'draft' || poStatus === 'partial' || poStatus === 'open'
                      ? 'open'
                      : 'neutral';
                return (
                  <CompactTransactionCard
                    key={po.id}
                    recordId={`po-${po.id}`}
                    selected={selected}
                    highlighted={isHighlighted}
                    muted={voided}
                    onToggleSelect={onToggleSelect}
                    selectLabel={`Select row ${po.id}`}
                    onClick={() => {
                      setHighlightedPoId(null);
                      void openPoWorkspace(po.id);
                    }}
                    primaryId={po.poNumber}
                    badge={<CompactStatusPill tone={poStatusTone}>{poStatusLabel}</CompactStatusPill>}
                    amount={formatCurrency(po.total, currency)}
                    amountTone={poAmountTone}
                    subtitle={po.vendorName}
                    meta={
                      <CompactTxnMeta
                        items={[
                          formatCompactTxnDate(po.poDate),
                          po.expectedDate ? `Expected ${formatCompactTxnDate(po.expectedDate)}` : null,
                        ]}
                      />
                    }
                  actions={
                    canWrite ? (
                      <>
                        {po.status === 'draft' && (
                          <Button
                            variant="primary"
                            size="sm"
                            disabled={busy}
                            onClick={async () => {
                              setBusy(true);
                              setErrorMsg(null);
                              try {
                                await commercialApi.releaseDraftPurchaseOrder(po.id);
                                triggerShortcutNotice(`Approved & released draft PO ${po.poNumber}`);
                                await loadData();
                              } catch (err: any) {
                                setErrorMsg(err?.message);
                                triggerShortcutNotice(err?.message || 'Release failed', 'error');
                              } finally {
                                setBusy(false);
                              }
                            }}
                            icon={<CheckCircle2 className="w-3 h-3" />}
                          >
                            Approve &amp; Release PO
                          </Button>
                        )}
                        {po.status !== 'draft' && po.status !== 'closed' && po.status !== 'cancelled' && (
                          <>
                            <Button
                              variant="emerald"
                              size="sm"
                              disabled={busy}
                              onClick={async () => {
                                setBusy(true);
                                setErrorMsg(null);
                                try {
                                  const res = await commercialApi.receivePurchaseOrder(po.id, {});
                                  triggerShortcutNotice(`Received ${po.poNumber} -> Bill ${res.bill?.billNumber}`);
                                  await loadData();
                                } catch (err: any) {
                                  setErrorMsg(err?.message);
                                  triggerShortcutNotice(err?.message || 'Receive failed', 'error');
                                } finally {
                                  setBusy(false);
                                }
                              }}
                              icon={<PackageCheck className="w-3 h-3" />}
                            >
                              Receive to Bill
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={busy}
                              onClick={async () => {
                                setBusy(true);
                                setErrorMsg(null);
                                try {
                                  const res = await commercialApi.createBillFromPurchaseOrder(po.id, {});
                                  triggerShortcutNotice(
                                    `Billed ${po.poNumber} -> Bill ${res.bill?.billNumber || ''} (3-way match)`
                                  );
                                  await loadData();
                                } catch (err: any) {
                                  setErrorMsg(err?.message);
                                  triggerShortcutNotice(err?.message || 'Could not bill this purchase order', 'error');
                                } finally {
                                  setBusy(false);
                                }
                              }}
                              icon={<FileText className="w-3 h-3" />}
                            >
                              Bill from PO
                            </Button>
                          </>
                        )}
                      </>
                    ) : undefined
                  }
                  />
                );
              }}
              renderCells={(po) => (
                <>
                  <td className={`${cellPad} whitespace-nowrap`}>
                    <RecordNumberLink
                      number={po.poNumber}
                      title={`Open purchase order ${po.poNumber}`}
                      onClick={() => {
                        setHighlightedPoId(null);
                        void openPoWorkspace(po.id);
                      }}
                    />
                  </td>
                  <td className={`${cellPad} font-sans font-semibold text-slate-900 dark:text-white`}>{po.vendorName}</td>
                  <td className={`${cellPad} text-slate-500 whitespace-nowrap`}>{po.poDate}</td>
                  <td className={`${cellPad} text-slate-500 whitespace-nowrap`}>{po.expectedDate || '—'}</td>
                  <td className={`${cellPad} text-right font-bold text-slate-900 dark:text-white tabular-nums`}>{formatCurrency(po.total, currency)}</td>
                  <td className={`${cellPad} text-center font-sans`}>{getPoStatusBadge(po.status)}</td>
                  <td className={`${cellPad} text-right font-sans`} onClick={(e) => e.stopPropagation()}>
                    {canWrite && po.status === 'draft' && (
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          setErrorMsg(null);
                          try {
                            await commercialApi.releaseDraftPurchaseOrder(po.id);
                            triggerShortcutNotice(`Approved & released draft PO ${po.poNumber}`);
                            await loadData();
                          } catch (err: any) {
                            setErrorMsg(err?.message);
                            triggerShortcutNotice(err?.message || 'Release failed', 'error');
                          } finally {
                            setBusy(false);
                          }
                        }}
                        icon={<CheckCircle2 className="w-3 h-3" />}
                      >
                        Approve &amp; Release PO
                      </Button>
                    )}
                    {canWrite && po.status !== 'draft' && po.status !== 'closed' && po.status !== 'cancelled' && (
                      <div className="inline-flex items-center gap-1.5">
                        <Button
                          variant="emerald"
                          size="sm"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            setErrorMsg(null);
                            try {
                              const res = await commercialApi.receivePurchaseOrder(po.id, {});
                              triggerShortcutNotice(`Received ${po.poNumber} -> Bill ${res.bill?.billNumber}`);
                              await loadData();
                            } catch (err: any) {
                              setErrorMsg(err?.message);
                              triggerShortcutNotice(err?.message || 'Receive failed', 'error');
                            } finally {
                              setBusy(false);
                            }
                          }}
                          icon={<PackageCheck className="w-3 h-3" />}
                        >
                          Receive to Bill
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            setErrorMsg(null);
                            try {
                              const res = await commercialApi.createBillFromPurchaseOrder(po.id, {});
                              triggerShortcutNotice(
                                `Billed ${po.poNumber} -> Bill ${res.bill?.billNumber || ''} (3-way match)`
                              );
                              await loadData();
                            } catch (err: any) {
                              setErrorMsg(err?.message);
                              triggerShortcutNotice(err?.message || 'Could not bill this purchase order', 'error');
                            } finally {
                              setBusy(false);
                            }
                          }}
                          title="Create the supplier bill from received quantities (3-way match against goods receipts)"
                          icon={<FileText className="w-3 h-3" />}
                        >
                          Bill from PO
                        </Button>
                      </div>
                    )}
                  </td>
                </>
              )}
              footer={
                <Pagination
                  page={poPage}
                  pageSize={pageSize}
                  total={filteredPurchaseOrders.length}
                  onPageChange={setPoPage}
                  onPageSizeChange={size => {
                    setPageSize(size);
                    setPoPage(1);
                  }}
                  label="purchase orders"
                />
              }
            />
          )}

          {/* AUTOMATED PROCUREMENT & REPLENISHMENT */}
          {effectiveTab === 'replenishment' && (
            <AutoProcurementPanel
              currency={currency}
              canWrite={canWrite}
              vendors={vendors}
              onOpenRequisition={(reqId) => void openProcWorkspace('requisition', reqId)}
              onOpenPurchaseOrder={(poId) => void openPoWorkspace(poId)}
              onNotify={(msg, tone) => triggerShortcutNotice(msg, tone)}
              onChanged={() => loadData()}
              onPlanSummaryChange={(s) =>
                setReplenishmentBadge(s.uncoveredActionableCount + s.pendingApprovalRunsCount)
              }
            />
          )}

          {/* PURCHASE REQUISITIONS */}
          {effectiveTab === 'requisitions' && (
            <BillsTable
              rows={pagedRequisitions}
              colSpan={8}
              emptyMessage={
                requisitions.length === 0
                  ? 'No purchase requisitions yet. Create one or scan reorder levels.'
                  : 'No requisitions match your search.'
              }
              highlightedId={highlightedReqId}
              recordIdPrefix="req"
              isRowVoided={req => ['rejected', 'cancelled'].includes(String(req.status).toLowerCase())}
              notify={(m, t) => triggerShortcutNotice(m, t)}
              exportName="requisitions-selection.csv"
              exportHeader={['Requisition #', 'Date', 'Needed By', 'Source', 'Lines', 'Status']}
              exportRows={(rows) =>
                rows.map((r: any) => [r.requisitionNumber, r.reqDate, r.neededByDate || '', r.demandSource || 'manual', (r.lines || []).length, r.status])
              }
              onRowClick={(req) => {
                setHighlightedReqId(null);
                void openProcWorkspace('requisition', Number(req.id));
              }}
              toolbar={
                <div className="register-toolbar flex-col min-[900px]:flex-row min-[900px]:items-center justify-between gap-3">
                  <div className="flex w-full min-[900px]:w-auto min-w-0 flex-col min-[600px]:flex-row min-[600px]:flex-wrap min-[600px]:items-center gap-2">
                    <span className="section-title min-w-0 truncate whitespace-nowrap">Purchase Requisitions</span>
                    <div className="relative w-full min-[600px]:w-56 min-[600px]:min-w-40">
                      <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" strokeWidth={1.75} aria-hidden="true" />
                      <input
                        type="text"
                        value={reqSearch}
                        onChange={(e) => {
                          setReqSearch(e.target.value);
                          setReqPage(1);
                        }}
                        placeholder="Search req #, item, source..."
                        aria-label="Search requisitions"
                        className="app-input pl-9"
                      />
                    </div>
                    <div className="w-full min-[600px]:w-36 min-[600px]:min-w-24">
                      <select
                        aria-label="Filter requisitions by status"
                        value={reqStatusFilter}
                        onChange={(e) => {
                          setReqStatusFilter(e.target.value as typeof reqStatusFilter);
                          setReqPage(1);
                        }}
                        className="app-input"
                      >
                        <option value="all">All Statuses</option>
                        <option value="draft">Draft</option>
                        <option value="submitted">Submitted</option>
                        <option value="approved">Approved</option>
                        <option value="converted">Converted</option>
                      </select>
                    </div>
                  </div>
                  <div className="flex w-full min-[900px]:w-auto flex-wrap items-center gap-2">
                    <select
                      value={shortfallJobId}
                      onChange={e => setShortfallJobId(e.target.value ? Number(e.target.value) : '')}
                      disabled={!canWrite || busy}
                      className="app-input app-input-mono w-full min-[600px]:max-w-[210px]"
                      title="Printing job whose material shortfall should raise a requisition"
                    >
                      <option value="">Select a printing job…</option>
                      {printingJobs.map(j => (
                        <option key={j.id} value={j.id}>
                          {j.jobNumber} — {j.title || j.customerName || `Job #${j.id}`}
                        </option>
                      ))}
                    </select>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!canWrite || busy}
                      icon={<Package className="w-3.5 h-3.5" />}
                      onClick={async () => {
                        if (!shortfallJobId) {
                          setErrorMsg('Select a printing job first.');
                          return;
                        }
                        setBusy(true);
                        setErrorMsg(null);
                        try {
                          const res = await commercialApi.generateDemandRequisitions({ jobId: Number(shortfallJobId) });
                          triggerShortcutNotice(
                            res.generated
                              ? 'Generated a material shortfall requisition for the selected job'
                              : 'That job has no material shortfall against current stock',
                            res.generated ? 'success' : 'info'
                          );
                          await loadData();
                        } catch (err: any) {
                          setErrorMsg(err?.message || 'Job shortfall scan failed');
                          triggerShortcutNotice(err?.message || 'Job shortfall scan failed', 'error');
                        } finally {
                          setBusy(false);
                        }
                      }}
                      title="Raise a requisition for raw material still required by the selected printing job"
                    >
                      Job Shortfall
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!canWrite || busy}
                      icon={<Package className="w-3.5 h-3.5" />}
                      onClick={async () => {
                        setBusy(true);
                        setErrorMsg(null);
                        try {
                          const res = await commercialApi.generateDemandRequisitions({});
                          triggerShortcutNotice(
                            res.generated
                              ? 'Generated demand requisition from stock reorder levels'
                              : 'No items are currently below their reorder point',
                            res.generated ? 'success' : 'info'
                          );
                          await loadData();
                        } catch (err: any) {
                          setErrorMsg(err?.message || 'Demand scan failed');
                          triggerShortcutNotice(err?.message || 'Demand scan failed', 'error');
                        } finally {
                          setBusy(false);
                        }
                      }}
                      title="Generate requisitions for every stocked item below its reorder point"
                    >
                      Scan Reorder Levels
                    </Button>
                  </div>
                </div>
              }
              renderHeader={() => (
                <>
                  <th>REQUISITION #</th>
                  <th>DATE</th>
                  <th>NEEDED BY</th>
                  <th>SOURCE</th>
                  <th className="text-right">EST. VALUE</th>
                  <th>LINES</th>
                  <th className="text-center">STATUS</th>
                  <th className="text-right">ACTIONS</th>
                </>
              )}
              renderMobileCard={(req: any, { selected, onToggleSelect, isHighlighted, voided }) => {
                const estValue = (req.lines || []).reduce(
                  (sum: number, l: any) => sum + Number(l.quantity || 0) * Number(l.estimatedUnitCost || 0),
                  0
                );
                const canApprove = ['draft', 'submitted'].includes(String(req.status));
                const canConvert = String(req.status) === 'approved';
                const reqStatus = String(req.status || '').toLowerCase();
                const reqStatusTone: CompactStatusTone =
                  reqStatus === 'approved'
                    ? 'paid'
                    : reqStatus === 'converted'
                      ? 'info'
                      : reqStatus === 'rejected' || reqStatus === 'cancelled'
                        ? 'danger'
                        : 'open';
                const reqStatusLabel =
                  reqStatus === 'approved'
                    ? 'Approved'
                    : reqStatus === 'converted'
                      ? 'Converted'
                      : reqStatus === 'rejected' || reqStatus === 'cancelled'
                        ? req.status
                        : req.status || 'Pending';
                const reqAmountTone: CompactAmountTone = voided
                  ? 'paid'
                  : reqStatus === 'approved' || reqStatus === 'converted'
                    ? 'paid'
                    : 'open';
                return (
                  <CompactTransactionCard
                    key={req.id}
                    recordId={`req-${req.id}`}
                    selected={selected}
                    highlighted={isHighlighted}
                    muted={voided}
                    onToggleSelect={onToggleSelect}
                    selectLabel={`Select row ${req.id}`}
                    onClick={() => {
                      setHighlightedReqId(null);
                      void openProcWorkspace('requisition', Number(req.id));
                    }}
                    primaryId={req.requisitionNumber}
                    badge={<CompactStatusPill tone={reqStatusTone}>{reqStatusLabel}</CompactStatusPill>}
                    amount={formatCurrency(estValue, currency)}
                    amountTone={reqAmountTone}
                    subtitle={String(req.demandSource || 'manual').replace('_', ' ')}
                    meta={
                      <CompactTxnMeta
                        items={[
                          formatCompactTxnDate(req.reqDate),
                          req.neededByDate ? `Needed ${formatCompactTxnDate(req.neededByDate)}` : null,
                          `${(req.lines || []).length} line(s)`,
                        ]}
                      />
                    }
                    actions={
                      canWrite && (canApprove || canConvert) ? (
                        <>
                          {canApprove && (
                            <Button
                              variant="emerald"
                              size="sm"
                              disabled={busy}
                              onClick={() => handleApproveRequisition(req)}
                              icon={<CheckCircle2 className="w-3 h-3" />}
                            >
                              Approve
                            </Button>
                          )}
                          {canConvert && (
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={busy}
                              onClick={() => {
                                const preferred =
                                  (req.lines || []).find((l: any) => l.preferredVendorId)?.preferredVendorId ||
                                  vendors[0]?.id ||
                                  0;
                                setConvertVendorId(preferred);
                                setConvertTarget(req);
                              }}
                              icon={<ArrowRight className="w-3 h-3" />}
                            >
                              Convert to PO
                            </Button>
                          )}
                        </>
                      ) : undefined
                    }
                  />
                );
              }}
              renderCells={(req: any) => {
                const estValue = (req.lines || []).reduce(
                  (sum: number, l: any) => sum + Number(l.quantity || 0) * Number(l.estimatedUnitCost || 0),
                  0
                );
                const canApprove = ['draft', 'submitted'].includes(String(req.status));
                const canConvert = String(req.status) === 'approved';
                return (
                  <>
                    <td className={`${cellPad} whitespace-nowrap`}>
                      <RecordNumberLink
                        number={req.requisitionNumber}
                        title={`Open requisition ${req.requisitionNumber}`}
                        onClick={() => {
                          setHighlightedReqId(null);
                          void openProcWorkspace('requisition', Number(req.id));
                        }}
                      />
                    </td>
                    <td className={`${cellPad} text-slate-500 whitespace-nowrap`}>{req.reqDate}</td>
                    <td className={`${cellPad} text-slate-500 whitespace-nowrap`}>{req.neededByDate || '—'}</td>
                    <td className={`${cellPad} font-sans font-semibold text-slate-900 dark:text-white capitalize`}>
                      {String(req.demandSource || 'manual').replace('_', ' ')}
                    </td>
                    <td className={`${cellPad} text-right font-bold text-slate-900 dark:text-white tabular-nums`}>
                      {formatCurrency(estValue, currency)}
                    </td>
                    <td className={`${cellPad} font-sans text-slate-600 dark:text-slate-300`}>
                      {(req.lines || []).length} line(s)
                      {(req.lines || [])[0] && (
                        <span className="block text-2xs text-slate-400 truncate max-w-[220px]">
                          {(req.lines || [])[0].description}
                        </span>
                      )}
                    </td>
                    <td className={`${cellPad} text-center font-sans`}>{getReqStatusBadge(req.status)}</td>
                    <td className={`${cellPad} text-right font-sans`} onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-1.5">
                        {canWrite && canApprove && (
                          <Button
                            variant="emerald"
                            size="sm"
                            disabled={busy}
                            onClick={() => handleApproveRequisition(req)}
                            icon={<CheckCircle2 className="w-3 h-3" />}
                          >
                            Approve
                          </Button>
                        )}
                        {canWrite && canConvert && (
                          <Button
                            variant="primary"
                            size="sm"
                            disabled={busy}
                            onClick={() => {
                              const preferred =
                                (req.lines || []).find((l: any) => l.preferredVendorId)?.preferredVendorId ||
                                vendors[0]?.id ||
                                0;
                              setConvertVendorId(preferred);
                              setConvertTarget(req);
                            }}
                            icon={<ArrowRight className="w-3 h-3" />}
                          >
                            Convert to PO
                          </Button>
                        )}
                      </div>
                    </td>
                  </>
                );
              }}
              footer={
                <Pagination
                  page={reqPage}
                  pageSize={pageSize}
                  total={filteredRequisitions.length}
                  onPageChange={setReqPage}
                  onPageSizeChange={size => {
                    setPageSize(size);
                    setReqPage(1);
                  }}
                  label="requisitions"
                />
              }
            />
          )}

          {/* GOODS RECEIPTS */}
          {effectiveTab === 'goodsReceipts' && (
            <BillsTable
              rows={pagedGoodsReceipts}
              colSpan={6}
              emptyMessage={
                goodsReceipts.length === 0
                  ? 'No goods receipts recorded yet.'
                  : 'No goods receipts match your search.'
              }
              highlightedId={highlightedGrnId}
              recordIdPrefix="grn"
              notify={(m, t) => triggerShortcutNotice(m, t)}
              exportName="goods-receipts-selection.csv"
              exportHeader={['Receipt #', 'Purchase Order', 'Vendor', 'Receipt Date', 'Lines', 'Status']}
              exportRows={(rows) =>
                rows.map((gr: any) => [gr.receiptNumber, gr.poNumber, gr.vendorName, gr.receiptDate, (gr.lines || []).length, gr.status || 'received'])
              }
              onRowClick={(gr) => {
                setHighlightedGrnId(null);
                void openProcWorkspace('grn', Number(gr.id));
              }}
              toolbar={
                <div className="register-toolbar flex-col min-[900px]:flex-row min-[900px]:items-center justify-between gap-3">
                  <span className="section-title min-w-0 truncate whitespace-nowrap">Goods Receipts</span>
                  <div className="flex w-full min-[900px]:w-auto min-w-0 flex-col min-[600px]:flex-row min-[600px]:flex-wrap min-[900px]:flex-nowrap items-stretch min-[600px]:items-center gap-2">
                    <div className="relative w-full min-[600px]:w-64 min-[600px]:min-w-44">
                      <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" strokeWidth={1.75} aria-hidden="true" />
                      <input
                        type="text"
                        value={grSearch}
                        onChange={(e) => {
                          setGrSearch(e.target.value);
                          setGrPage(1);
                        }}
                        placeholder="Search receipt #, PO #, vendor..."
                        aria-label="Search goods receipts"
                        className="app-input pl-9"
                      />
                    </div>
                    <div className="w-full min-[600px]:w-44 min-[600px]:min-w-28">
                      <select
                        aria-label="Sort goods receipts"
                        value={grSort}
                        onChange={(e) => setGrSort(e.target.value as typeof grSort)}
                        className="app-input"
                      >
                        <option value="date_desc">Date (Newest)</option>
                        <option value="date_asc">Date (Oldest)</option>
                        <option value="number_asc">Receipt # (A–Z)</option>
                      </select>
                    </div>
                    {canWrite && (
                      <Button
                        variant="emerald"
                        size="sm"
                        className="shrink-0 w-full min-[600px]:w-auto"
                        onClick={() => {
                          const openPo = purchaseOrders.find(p => p.status !== 'closed' && p.status !== 'cancelled');
                          setGrPoId(openPo?.id || 0);
                          setIsGrModalOpen(true);
                        }}
                        icon={<PackageCheck className="w-3.5 h-3.5" />}
                      >
                        Record Receipt
                      </Button>
                    )}
                  </div>
                </div>
              }
              renderHeader={() => (
                <>
                  <th>RECEIPT #</th>
                  <th>PURCHASE ORDER</th>
                  <th>VENDOR</th>
                  <th>RECEIPT DATE</th>
                  <th>LINES</th>
                  <th className="text-center">STATUS</th>
                </>
              )}
              renderMobileCard={(gr: any, { selected, onToggleSelect, isHighlighted }) => (
                <CompactTransactionCard
                  key={gr.id}
                  recordId={`grn-${gr.id}`}
                  selected={selected}
                  highlighted={isHighlighted}
                  onToggleSelect={onToggleSelect}
                  selectLabel={`Select row ${gr.id}`}
                  onClick={() => {
                    setHighlightedGrnId(null);
                    void openProcWorkspace('grn', Number(gr.id));
                  }}
                  primaryId={gr.receiptNumber}
                  badge={<CompactStatusPill tone="paid">{gr.status || 'received'}</CompactStatusPill>}
                  amount={`${(gr.lines || []).length} lines`}
                  amountTone="neutral"
                  subtitle={gr.vendorName}
                  meta={
                    <CompactTxnMeta
                      items={[gr.poNumber || null, formatCompactTxnDate(gr.receiptDate)]}
                    />
                  }
                />
              )}
              renderCells={(gr: any) => (
                <>
                  <td className={`${cellPad} whitespace-nowrap`}>
                    <RecordNumberLink
                      number={gr.receiptNumber}
                      title={`Open goods receipt ${gr.receiptNumber}`}
                      onClick={() => {
                        setHighlightedGrnId(null);
                        void openProcWorkspace('grn', Number(gr.id));
                      }}
                    />
                  </td>
                  <td className={`${cellPad} whitespace-nowrap`} onClick={(e) => e.stopPropagation()}>
                    <RecordNumberLink
                      number={gr.poNumber}
                      onClick={() => {
                        openBillRecord({ poNumber: gr.poNumber, tab: 'purchaseOrders' });
                        setCurrentView?.('purchase-orders');
                      }}
                    />
                  </td>
                  <td className={`${cellPad} font-sans font-semibold text-slate-900 dark:text-white`}>{gr.vendorName}</td>
                  <td className={`${cellPad} text-slate-500 whitespace-nowrap`}>{gr.receiptDate}</td>
                  <td className={`${cellPad} font-sans text-slate-600 dark:text-slate-300`}>
                    {(gr.lines || []).length} line(s)
                    {(gr.lines || [])[0] && (
                      <span className="block text-2xs text-slate-400 truncate max-w-[240px]">
                        {(gr.lines || [])[0].description} · {Number((gr.lines || [])[0].quantityReceived || 0)}
                      </span>
                    )}
                  </td>
                  <td className={`${cellPad} text-center font-sans`}>
                    <StatusBadge tone="success" icon={<CheckCircle2 className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
                      {gr.status || 'received'}
                    </StatusBadge>
                  </td>
                </>
              )}
              footer={
                <Pagination
                  page={grPage}
                  pageSize={pageSize}
                  total={filteredGoodsReceipts.length}
                  onPageChange={setGrPage}
                  onPageSizeChange={size => {
                    setPageSize(size);
                    setGrPage(1);
                  }}
                  label="goods receipts"
                />
              }
            />
          )}

          {/* BILL PAYMENTS */}
          {effectiveTab === 'payments' && (
            <BillsTable
              rows={pagedBillPayments}
              colSpan={8}
              emptyMessage={
                billPayments.length === 0
                  ? 'No supplier payments recorded yet.'
                  : 'No supplier payments match your search.'
              }
              selectedId={detailBillPayment?.id ?? null}
              highlightedId={highlightedBillPaymentId}
              recordIdPrefix="bill-payment"
              isRowVoided={bp => Boolean(bp.isVoided)}
              toolbar={
                <div className="register-toolbar flex-col min-[900px]:flex-row min-[900px]:items-center justify-between gap-3">
                  <span className="section-title min-w-0 truncate whitespace-nowrap">Supplier Payments &amp; Allocations</span>
                  <div className="flex w-full min-[900px]:w-auto min-w-0 flex-col min-[600px]:flex-row min-[600px]:flex-wrap min-[900px]:flex-nowrap items-stretch min-[600px]:items-center gap-2">
                    <div className="relative w-full min-[600px]:w-64 min-[600px]:min-w-44">
                      <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" strokeWidth={1.75} aria-hidden="true" />
                      <input
                        type="text"
                        value={bpSearch}
                        onChange={(e) => {
                          setBpSearch(e.target.value);
                          setBpPage(1);
                        }}
                        placeholder="Search payment #, vendor, method..."
                        aria-label="Search supplier payments"
                        className="app-input pl-9"
                      />
                    </div>
                    <div className="w-full min-[600px]:w-44 min-[600px]:min-w-28">
                      <select
                        aria-label="Sort supplier payments"
                        value={bpSort}
                        onChange={(e) => setBpSort(e.target.value as typeof bpSort)}
                        className="app-input"
                      >
                        <option value="date_desc">Date (Newest)</option>
                        <option value="date_asc">Date (Oldest)</option>
                        <option value="amount_desc">Amount (High–Low)</option>
                        <option value="amount_asc">Amount (Low–High)</option>
                        <option value="number_asc">Payment # (A–Z)</option>
                      </select>
                    </div>
                    {canWrite && (
                      <Button
                        variant="emerald"
                        size="sm"
                        className="shrink-0 w-full min-[600px]:w-auto"
                        onClick={() => openPayModalForBill()}
                        icon={<Plus className="w-3.5 h-3.5" />}
                      >
                        Pay Bills
                      </Button>
                    )}
                  </div>
                </div>
              }
              notify={(m, t) => triggerShortcutNotice(m, t)}
              exportName="bill-payments-selection.csv"
              exportHeader={['Payment', 'Vendor', 'Date', 'Method & Ref', 'Account', 'Amount', 'Status']}
              exportRows={(rows) =>
                rows.map((bp) => [bp.paymentNumber, bp.vendorName, bp.paymentDate, `${bp.paymentMethod || 'Bank Transfer'}${bp.referenceNumber || bp.checkNumber ? ` (${bp.referenceNumber || bp.checkNumber})` : ''}`, bp.bankAccountName, bp.amount, bp.isVoided ? 'Voided' : 'Posted'])
              }
              onRowClick={(bp) => {
                setHighlightedBillPaymentId(null);
                void openProcWorkspace('payment', bp.id);
              }}
              onRowContextMenu={(bp, pt) =>
                setBillContextMenu({
                  point: pt,
                  kind: 'billPayment',
                  record: bp,
                  resolved: resolveActions(buildBillPaymentActions(bp), buildBillPaymentContext(bp)),
                  ctx: buildBillPaymentContext(bp),
                })
              }
              renderHeader={() => (
                <>
                  <th>PAYMENT #</th>
                  <th>VENDOR</th>
                  <th>DATE</th>
                  <th>METHOD / REF</th>
                  <th>PAYMENT ACCOUNT</th>
                  <th className="text-right">AMOUNT</th>
                  <th className="text-center">STATUS</th>
                  <th className="text-right">ACTIONS</th>
                </>
              )}
              renderMobileCard={(bp, { selected, onToggleSelect, isHighlighted, voided }) => (
                <CompactTransactionCard
                  key={bp.id}
                  recordId={`bill-payment-${bp.id}`}
                  selected={selected}
                  highlighted={isHighlighted}
                  muted={voided}
                  onToggleSelect={onToggleSelect}
                  selectLabel={`Select row ${bp.id}`}
                  onClick={() => {
                    setHighlightedBillPaymentId(null);
                    void openProcWorkspace('payment', bp.id);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setBillContextMenu({
                      point: { x: e.clientX, y: e.clientY },
                      kind: 'billPayment',
                      record: bp,
                      resolved: resolveActions(buildBillPaymentActions(bp), buildBillPaymentContext(bp)),
                      ctx: buildBillPaymentContext(bp),
                    });
                  }}
                  primaryId={bp.paymentNumber}
                  badge={
                    <CompactStatusPill tone={bp.isVoided ? 'neutral' : 'paid'}>
                      {bp.isVoided ? 'Voided' : 'Posted'}
                    </CompactStatusPill>
                  }
                  amount={formatCurrency(bp.amount, currency)}
                  amountTone={bp.isVoided ? 'paid' : 'positive'}
                  subtitle={bp.vendorName}
                  meta={
                    <CompactTxnMeta
                      items={[
                        formatCompactTxnDate(bp.paymentDate),
                        `${bp.paymentMethod || (bp.checkNumber ? 'Check' : 'Bank Transfer')}${bp.referenceNumber || bp.checkNumber ? ` · ${bp.referenceNumber || bp.checkNumber}` : ''}`,
                        bp.bankAccountName || null,
                      ]}
                    />
                  }
                  actions={renderBillPaymentActions(bp) || undefined}
                />
              )}
              renderCells={(bp) => (
                <>
                  <td className={`${cellPad} whitespace-nowrap`}>
                    <RecordNumberLink
                      number={bp.paymentNumber}
                      title={`Inspect ${bp.paymentNumber}`}
                      onClick={() => {
                        setHighlightedBillPaymentId(null);
                        void openProcWorkspace('payment', bp.id);
                      }}
                    />
                  </td>
                  <td className={`${cellPad} font-sans font-semibold text-slate-900 dark:text-white`}>{bp.vendorName}</td>
                  <td className={`${cellPad} text-slate-500 whitespace-nowrap`}>{bp.paymentDate}</td>
                  <td className={`${cellPad} font-sans text-slate-600 dark:text-slate-300`}>
                    <span>{bp.paymentMethod || (bp.checkNumber ? 'Check' : 'Bank Transfer')}</span>
                    {(bp.referenceNumber || bp.checkNumber) && (
                      <span className="ml-1.5 font-mono text-2xs text-slate-500">
                        · {bp.referenceNumber || bp.checkNumber}
                      </span>
                    )}
                  </td>
                  <td className={`${cellPad} font-sans text-slate-600 dark:text-slate-300`}>{bp.bankAccountName}</td>
                  <td className={`${cellPad} text-right font-bold tabular-nums text-emerald-600 dark:text-emerald-400`}>{formatCurrency(bp.amount, currency)}</td>
                  <td className={`${cellPad} text-center font-sans`}>
                    <StatusBadge tone={bp.isVoided ? 'neutral' : 'success'}>
                      {bp.isVoided ? 'Voided' : 'Posted'}
                    </StatusBadge>
                  </td>
                  <td className={`${cellPad} text-right font-sans`} onClick={e => e.stopPropagation()}>{renderBillPaymentActions(bp)}</td>
                </>
              )}
              footer={
                <Pagination
                  page={bpPage}
                  pageSize={pageSize}
                  total={filteredBillPayments.length}
                  onPageChange={setBpPage}
                  onPageSizeChange={size => {
                    setPageSize(size);
                    setBpPage(1);
                  }}
                  label="payments"
                />
              }
            />
          )}

          {/* VENDOR CREDITS */}
          {effectiveTab === 'vendorCredits' && (
            <BillsTable
              rows={pagedVendorCredits}
              colSpan={7}
              emptyMessage={
                vendorCredits.length === 0
                  ? 'No vendor credits issued.'
                  : 'No vendor credits match your search.'
              }
              highlightedId={highlightedVcId}
              recordIdPrefix="vc"
              isRowVoided={vc => vc.status === 'voided'}
              notify={(m, t) => triggerShortcutNotice(m, t)}
              exportName="vendor-credits-selection.csv"
              exportHeader={['Credit #', 'Vendor', 'Date', 'Total', 'Remaining', 'Status']}
              exportRows={(rows) =>
                rows.map((vc) => [vc.creditNumber, vc.vendorName, vc.creditDate, vc.total, vc.remainingCredit, vc.status])
              }
              onRowClick={(vc) => {
                setHighlightedVcId(null);
                void openProcWorkspace('vendorCredit', vc.id);
              }}
              toolbar={
                <div className="register-toolbar flex-col min-[900px]:flex-row min-[900px]:items-center justify-between gap-3">
                  <span className="section-title min-w-0 truncate whitespace-nowrap">Supplier Vendor Credits</span>
                  <div className="flex w-full min-[900px]:w-auto min-w-0 flex-col min-[600px]:flex-row min-[600px]:flex-wrap min-[900px]:flex-nowrap items-stretch min-[600px]:items-center gap-2">
                    <div className="relative w-full min-[600px]:w-64 min-[600px]:min-w-44">
                      <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" strokeWidth={1.75} aria-hidden="true" />
                      <input
                        type="text"
                        value={vcSearch}
                        onChange={(e) => {
                          setVcSearch(e.target.value);
                          setVcPage(1);
                        }}
                        placeholder="Search credit #, vendor or status..."
                        aria-label="Search vendor credits"
                        className="app-input pl-9"
                      />
                    </div>
                    <div className="w-full min-[600px]:w-44 min-[600px]:min-w-28">
                      <select
                        aria-label="Sort vendor credits"
                        value={vcSort}
                        onChange={(e) => setVcSort(e.target.value as typeof vcSort)}
                        className="app-input"
                      >
                        <option value="date_desc">Date (Newest)</option>
                        <option value="date_asc">Date (Oldest)</option>
                        <option value="total_desc">Total Credit (High–Low)</option>
                        <option value="total_asc">Total Credit (Low–High)</option>
                      </select>
                    </div>
                    {canWrite && (
                      <Button
                        variant="primary"
                        size="sm"
                        className="shrink-0 w-full min-[600px]:w-auto"
                        onClick={() => setIsVcModalOpen(true)}
                        icon={<Plus className="w-3.5 h-3.5" />}
                      >
                        New Vendor Credit
                      </Button>
                    )}
                  </div>
                </div>
              }
              renderHeader={() => (
                <>
                  <th>CREDIT #</th>
                  <th>VENDOR</th>
                  <th>DATE</th>
                  <th className="text-right">TOTAL</th>
                  <th className="text-right">REMAINING</th>
                  <th className="text-center">STATUS</th>
                  <th className="text-right">ACTIONS</th>
                </>
              )}
              renderMobileCard={(vc, { selected, onToggleSelect, isHighlighted, voided }) => {
                const vcStatus = String(vc.status || '').toLowerCase();
                const vcStatusTone: CompactStatusTone =
                  vcStatus === 'voided' ? 'neutral' : vcStatus === 'open' ? 'info' : 'paid';
                const vcStatusLabel = vcStatus === 'voided' ? 'Voided' : vcStatus === 'open' ? 'Open' : vc.status;
                const vcAmountTone: CompactAmountTone =
                  vcStatus === 'open' && vc.remainingCredit > 0 ? 'positive' : 'paid';
                return (
                  <CompactTransactionCard
                    key={vc.id}
                    recordId={`vc-${vc.id}`}
                    selected={selected}
                    highlighted={isHighlighted}
                    muted={voided}
                    onToggleSelect={onToggleSelect}
                    selectLabel={`Select row ${vc.id}`}
                    onClick={() => {
                      setHighlightedVcId(null);
                      void openProcWorkspace('vendorCredit', vc.id);
                    }}
                    primaryId={vc.creditNumber}
                    badge={<CompactStatusPill tone={vcStatusTone}>{vcStatusLabel}</CompactStatusPill>}
                    amount={formatCurrency(vc.remainingCredit, currency)}
                    amountTone={vcAmountTone}
                    subtitle={vc.vendorName}
                    meta={
                      <CompactTxnMeta
                        items={[
                          formatCompactTxnDate(vc.creditDate),
                          `Total Credit ${formatCurrency(vc.total, currency)}`,
                        ]}
                      />
                    }
                  actions={
                    canWrite && vc.status === 'open' && vc.remainingCredit > 0 ? (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => {
                          const openB = bills.filter(b => b.vendorId === vc.vendorId && b.status !== 'voided' && b.balanceDue > 0);
                          setApplyVcTarget(vc);
                          setApplyVcBillId(openB[0]?.id || 0);
                          setApplyVcAmt(String(Math.min(vc.remainingCredit, openB[0]?.balanceDue || vc.remainingCredit)));
                        }}
                      >
                        Apply to Bill
                      </Button>
                    ) : undefined
                  }
                  />
                );
              }}
              renderCells={(vc) => (
                <>
                  <td className={`${cellPad} whitespace-nowrap`}>
                    <RecordNumberLink
                      number={vc.creditNumber}
                      title={`Open ${vc.creditNumber} workspace`}
                      onClick={() => {
                        setHighlightedVcId(null);
                        void openProcWorkspace('vendorCredit', vc.id);
                      }}
                    />
                  </td>
                  <td className={`${cellPad} font-sans font-semibold text-slate-900 dark:text-white`}>{vc.vendorName}</td>
                  <td className={`${cellPad} text-slate-500 whitespace-nowrap`}>{vc.creditDate}</td>
                  <td className={`${cellPad} text-right font-bold tabular-nums`}>{formatCurrency(vc.total, currency)}</td>
                  <td className={`${cellPad} text-right font-bold tabular-nums text-emerald-600 dark:text-emerald-400`}>
                    {formatCurrency(vc.remainingCredit, currency)}
                  </td>
                  <td className={`${cellPad} text-center font-sans`}>{getVcStatusBadge(vc)}</td>
                  <td className={`${cellPad} text-right font-sans`} onClick={(e) => e.stopPropagation()}>
                    {canWrite && vc.status === 'open' && vc.remainingCredit > 0 && (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => {
                          const openB = bills.filter(b => b.vendorId === vc.vendorId && b.status !== 'voided' && b.balanceDue > 0);
                          setApplyVcTarget(vc);
                          setApplyVcBillId(openB[0]?.id || 0);
                          setApplyVcAmt(String(Math.min(vc.remainingCredit, openB[0]?.balanceDue || vc.remainingCredit)));
                        }}
                      >
                        Apply to Bill
                      </Button>
                    )}
                  </td>
                </>
              )}
              footer={
                <Pagination
                  page={vcPage}
                  pageSize={pageSize}
                  total={filteredVendorCredits.length}
                  onPageChange={setVcPage}
                  onPageSizeChange={size => {
                    setPageSize(size);
                    setVcPage(1);
                  }}
                  label="vendor credits"
                />
              }
            />
          )}
        </>
      </ContentReveal>

      {/* ENTER BILL MODAL */}
      <ModalShell open={isBillModalOpen} onClose={() => setIsBillModalOpen(false)} size="5xl">
        <ModalHeader
          title="Enter Supplier Bill"
          subtitle="Posts to Accounts Payable & Inventory / General Ledger"
          icon={<Receipt className="h-4 w-4" />}
          tone="brand"
          onClose={() => setIsBillModalOpen(false)}
        />
        <form onSubmit={handleBillSubmit} className="flex min-h-0 flex-1 flex-col">
          {(() => {
            const billSubtotal = billLines.reduce((sum, l) => sum + (Number(l.quantity) || 0) * (Number(l.unitCost) || 0), 0);
            const billUseTax = billLines.reduce(
              (sum, l) => sum + (Number(l.quantity) || 0) * (Number(l.unitCost) || 0) * ((Number(l.useTaxRate) || 0) / 100),
              0
            );
            const billGrandTotal = billSubtotal + billUseTax;
            const activeBillVendor = vendors.find(v => v.id === billVendorId);
            return (
              <>
                <div className="min-h-0 flex-1 overflow-y-auto p-4 min-[600px]:p-5">
                  <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-[minmax(0,1fr)_272px]">
                    <div className="space-y-4">
                      <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-4">
                        <div className="min-[600px]:col-span-2">
                          <FormField label="Vendor" required>
                            <select value={billVendorId} onChange={e => setBillVendorId(Number(e.target.value))} className="app-input">
                              {vendors.map(v => <option key={v.id} value={v.id}>{v.companyName}</option>)}
                            </select>
                          </FormField>
                        </div>
                        <FormField label="Vendor Bill #">
                          <input
                            type="text"
                            value={billNumberInput}
                            onChange={e => setBillNumberInput(e.target.value)}
                            placeholder={billNumberPreview || 'Auto if blank'}
                            className="app-input app-input-mono"
                          />
                          {billNumberPreview && (
                            <p className="mt-1 text-2xs font-mono text-brand-700 dark:text-brand-300">
                              Auto-generated number if blank: {billNumberPreview}
                            </p>
                          )}
                        </FormField>
                        <FormField label="Bill Date">
                          <input type="date" value={billDate} onChange={e => setBillDate(e.target.value)} className="app-input app-input-mono" />
                        </FormField>
                      </div>
                      <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
                        <FormField label="Currency">
                          <select
                            value={billCurrency}
                            onChange={e => {
                              setBillCurrency(e.target.value);
                              if (e.target.value === baseCurrency) setBillFxRate('1');
                              else {
                                const known = fxRateFor(e.target.value);
                                if (known) setBillFxRate(String(known));
                              }
                            }}
                            className="app-input"
                          >
                            {fxOptions.map(o => (
                              <option key={o.code} value={o.code}>{o.label}</option>
                            ))}
                          </select>
                        </FormField>
                        {billCurrency !== baseCurrency && (
                          <FormField label="FX Rate">
                            <input type="number" step="0.0001" value={billFxRate} onChange={e => setBillFxRate(e.target.value)} className="app-input app-input-mono text-right" />
                          </FormField>
                        )}
                        <FormField label="Memo">
                          <input type="text" value={billMemo} onChange={e => setBillMemo(e.target.value)} placeholder="Optional bill memo" className="app-input" />
                        </FormField>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="modal-section-title !mb-0">Expense / Inventory Receipt Lines</span>
                          <button
                            type="button"
                            onClick={() =>
                              setBillLines(prev => [
                                ...prev,
                                { itemId: '', accountId: expenseAndAssetAccts[0]?.id || 0, description: '', quantity: '1', unitCost: '0', useTaxRate: '0' },
                              ])
                            }
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-brand-600 transition hover:bg-brand-50 dark:text-brand-400 dark:hover:bg-brand-500/10"
                          >
                            <Plus className="h-3.5 w-3.5" /> Add Line
                          </button>
                        </div>
                        <div className="space-y-2">
                          {billLines.map((l, idx) => (
                            <div key={idx} className="grid grid-cols-2 min-[768px]:grid-cols-12 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 dark:border-white/[0.08] dark:bg-white/[0.03]">
                              <div className="col-span-2 min-[600px]:col-span-1 min-[768px]:col-span-3">
                                <select
                                  value={l.itemId}
                                  onChange={e => {
                                    const it = stockableItems.find(x => String(x.id) === e.target.value);
                                    setBillLines(prev =>
                                      prev.map((row, i) =>
                                        i !== idx ? row : { ...row, itemId: e.target.value, description: it ? it.name : row.description }
                                      )
                                    );
                                  }}
                                  className="app-input !px-2 text-xs"
                                >
                                  <option value="">Expense Account Only</option>
                                  {stockableItems.map(it => (
                                    <option key={it.id} value={it.id}>{it.name} ({it.purchase_unit})</option>
                                  ))}
                                </select>
                              </div>
                              <div className="col-span-2 min-[600px]:col-span-1 min-[768px]:col-span-3">
                                <select
                                  value={l.accountId}
                                  onChange={e => setBillLines(prev => prev.map((r, i) => (i === idx ? { ...r, accountId: Number(e.target.value) } : r)))}
                                  className="app-input !px-2 text-xs"
                                >
                                  {expenseAndAssetAccts.map(a => (
                                    <option key={a.id} value={a.id}>{a.code} - {a.name}</option>
                                  ))}
                                </select>
                              </div>
                              <div className="col-span-2 min-[768px]:col-span-2 min-w-0">
                                <input type="text" placeholder="Desc" value={l.description} onChange={e => setBillLines(prev => prev.map((r, i) => (i === idx ? { ...r, description: e.target.value } : r)))} className="app-input min-w-0 !px-2 text-xs" required />
                              </div>
                              <div className="col-span-1 min-[768px]:col-span-1 min-w-0">
                                <input type="number" step="0.01" placeholder="Qty" value={l.quantity} onChange={e => setBillLines(prev => prev.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r)))} className="app-input app-input-mono min-w-0 !px-1.5 text-right text-xs" />
                              </div>
                              <div className="col-span-1 min-[768px]:col-span-2 min-w-0">
                                <input type="number" step="0.01" placeholder="Cost" value={l.unitCost} onChange={e => setBillLines(prev => prev.map((r, i) => (i === idx ? { ...r, unitCost: e.target.value } : r)))} className="app-input app-input-mono min-w-0 !px-1.5 text-right text-xs" />
                              </div>
                              <div className="col-span-2 min-[768px]:col-span-1 min-w-0">
                                <input type="number" step="0.01" title="Use Tax %" placeholder="Tax%" value={l.useTaxRate} onChange={e => setBillLines(prev => prev.map((r, i) => (i === idx ? { ...r, useTaxRate: e.target.value } : r)))} className="app-input app-input-mono min-w-0 !px-1 text-right text-xs" />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>

                    <aside className="modal-paper h-fit space-y-3 p-4 min-[900px]:sticky min-[900px]:top-0">
                      <div className="modal-section-title">Bill Preview</div>
                      <div className="space-y-1.5 text-caption">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-500 dark:text-slate-400">Vendor</span>
                          <span className="truncate font-semibold text-slate-900 dark:text-white">{activeBillVendor?.companyName || '—'}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-500 dark:text-slate-400">Bill #</span>
                          <span className="font-mono text-2xs text-slate-800 dark:text-slate-100">{billNumberInput || billNumberPreview || 'Auto'}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-500 dark:text-slate-400">Date</span>
                          <span className="font-mono text-2xs text-slate-800 dark:text-slate-100">{billDate}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-500 dark:text-slate-400">Currency</span>
                          <span className="font-mono text-2xs font-semibold text-slate-800 dark:text-slate-100">{billCurrency}</span>
                        </div>
                      </div>
                      <div className="space-y-1.5 border-t border-slate-200 pt-3 text-caption dark:border-white/10">
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500 dark:text-slate-400">Subtotal</span>
                          <span className="font-mono tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(billSubtotal, billCurrency)}</span>
                        </div>
                        {billUseTax > 0 && (
                          <div className="flex items-center justify-between text-amber-700 dark:text-amber-300">
                            <span>Use Tax</span>
                            <span className="font-mono tabular-nums">{formatCurrency(billUseTax, billCurrency)}</span>
                          </div>
                        )}
                        <div className="flex items-baseline justify-between border-t border-dashed border-slate-200 pt-2 dark:border-white/10">
                          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Total Payable</span>
                          <span className="font-mono text-lg font-bold tabular-nums text-brand-700 dark:text-brand-400">{formatCurrency(billGrandTotal, billCurrency)}</span>
                        </div>
                      </div>
                    </aside>
                  </div>
                </div>
                <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 min-[600px]:px-[22px] py-3.5 dark:border-white/10">
                  <span className="modal-status">
                    {activeBillVendor?.companyName || 'Select vendor'} · {billLines.length} line{billLines.length === 1 ? '' : 's'}
                  </span>
                  <div className="flex w-full min-[600px]:w-auto items-center gap-2.5">
                    <button type="button" onClick={() => setIsBillModalOpen(false)} className="btn btn-secondary modal-btn-secondary flex-1 min-[600px]:flex-initial">Cancel</button>
                    <button type="submit" disabled={busy} className="btn modal-btn-primary flex-1 min-[600px]:flex-initial">
                      {busy ? 'Posting...' : 'Post Bill to AP'}
                    </button>
                  </div>
                </footer>
              </>
            );
          })()}
        </form>
      </ModalShell>

      {/* CREATE PO MODAL */}
      <NewPurchaseOrderModal
        open={isPoModalOpen}
        onClose={() => setIsPoModalOpen(false)}
        vendors={vendors}
        inventoryItems={inventoryItems}
        accounts={accounts}
        onCreated={async () => {
          setActiveTab('purchaseOrders');
          await loadData();
        }}
      />

      {/* PAY BILLS MODAL */}
      <PayBillsModal
        open={isPayModalOpen}
        onClose={() => {
          setIsPayModalOpen(false);
          setPayTargetBill(null);
        }}
        initialVendorId={payTargetVendorId}
        initialBill={payTargetBill}
        onPaid={loadData}
        onOpenBill={(b) => {
          setIsPayModalOpen(false);
          openBillRecord({ billId: b.id, billNumber: b.billNumber, tab: 'bills' });
        }}
      />

      {/* VENDOR CREDIT & APPLY MODALS */}
      <ModalShell open={isVcModalOpen} onClose={() => setIsVcModalOpen(false)} size="md">
        <ModalHeader
          title="Record Vendor Credit"
          icon={<Receipt className="h-4 w-4" />}
          onClose={() => setIsVcModalOpen(false)}
        />
        <form onSubmit={handleCreateVc} className="flex min-h-0 flex-1 flex-col">
          <ModalBody className="space-y-4">
            <FormField label="Vendor">
              <select value={vcVendorId} onChange={e => setVcVendorId(Number(e.target.value))} className="app-input">
                {vendors.map(v => <option key={v.id} value={v.id}>{v.companyName}</option>)}
              </select>
            </FormField>
            <FormField label="Description" required>
              <input type="text" value={vcDesc} onChange={e => setVcDesc(e.target.value)} className="app-input" required />
            </FormField>
            <FormField label="Credit Amount" required>
              <input type="number" step="0.01" value={vcAmount} onChange={e => setVcAmount(e.target.value)} className="app-input font-mono tabular-nums" required />
            </FormField>
          </ModalBody>
          <ModalFooter
            right={
              <>
                <Button variant="secondary" onClick={() => setIsVcModalOpen(false)}>Cancel</Button>
                <Button type="submit" variant="primary" disabled={busy}>Post Vendor Credit</Button>
              </>
            }
          />
        </form>
      </ModalShell>

      <ModalShell open={Boolean(applyVcTarget)} onClose={() => setApplyVcTarget(null)} size="md">
        <ModalHeader
          title={`Apply ${applyVcTarget?.creditNumber ?? ''} to Bill`}
          icon={<Receipt className="h-4 w-4" />}
          onClose={() => setApplyVcTarget(null)}
        />
        {applyVcTarget && (
          <form onSubmit={handleApplyVc} className="flex min-h-0 flex-1 flex-col">
            <ModalBody className="space-y-4">
              <FormField label="Open Vendor Bill" required>
                <select value={applyVcBillId} onChange={e => setApplyVcBillId(Number(e.target.value))} className="app-input" required>
                  <option value={0}>Select bill...</option>
                  {bills
                    .filter(b => b.vendorId === applyVcTarget.vendorId && b.status !== 'voided' && b.balanceDue > 0)
                    .map(b => (
                      <option key={b.id} value={b.id}>{b.billNumber} (Due: {formatCurrency(b.balanceDue, currency)})</option>
                    ))}
                </select>
              </FormField>
              <FormField label="Amount" required>
                <input type="number" step="0.01" value={applyVcAmt} onChange={e => setApplyVcAmt(e.target.value)} className="app-input font-mono tabular-nums" required />
              </FormField>
            </ModalBody>
            <ModalFooter
              right={
                <>
                  <Button variant="secondary" onClick={() => setApplyVcTarget(null)}>Cancel</Button>
                  <Button type="submit" variant="primary" disabled={busy || !applyVcBillId}>Apply Credit</Button>
                </>
              }
            />
          </form>
        )}
      </ModalShell>

      {/* NEW REQUISITION MODAL */}
      <ModalShell open={isReqModalOpen} onClose={() => setIsReqModalOpen(false)} size="md">
        <ModalHeader
          title="New Purchase Requisition"
          icon={<ClipboardList className="h-4 w-4" />}
          onClose={() => setIsReqModalOpen(false)}
        />
        <form onSubmit={handleRequisitionSubmit} className="flex min-h-0 flex-1 flex-col">
          <ModalBody className="space-y-4">
            <FormField label="Preferred Vendor (optional)">
              <select value={reqVendorId} onChange={e => setReqVendorId(Number(e.target.value))} className="app-input">
                <option value={0}>No preference</option>
                {vendors.map(v => (
                  <option key={v.id} value={v.id}>{v.companyName}</option>
                ))}
              </select>
            </FormField>
            <FormField label="Stock Item (optional)">
              <select
                value={reqItemId}
                onChange={e => {
                  const it = stockableItems.find(x => String(x.id) === e.target.value);
                  setReqItemId(e.target.value);
                  if (it) {
                    setReqDesc(it.name);
                    setReqCost(String(Number(it.unit_cost || 0)));
                  }
                }}
                className="app-input"
              >
                <option value="">Custom line</option>
                {stockableItems.map(it => (
                  <option key={it.id} value={it.id}>{it.name}</option>
                ))}
              </select>
            </FormField>
            <FormField label="Description" required>
              <input type="text" value={reqDesc} onChange={e => setReqDesc(e.target.value)} className="app-input" required />
            </FormField>
            <div className="grid grid-cols-1 min-[600px]:grid-cols-3 gap-2">
              <FormField label="Quantity" required>
                <input type="number" step="0.001" value={reqQty} onChange={e => setReqQty(e.target.value)} className="app-input app-input-mono" required />
              </FormField>
              <FormField label="Est. Unit Cost">
                <input type="number" step="0.01" value={reqCost} onChange={e => setReqCost(e.target.value)} className="app-input app-input-mono" />
              </FormField>
              <FormField label="Needed By">
                <input type="date" value={reqNeededBy} onChange={e => setReqNeededBy(e.target.value)} className="app-input app-input-mono" />
              </FormField>
            </div>
            <FormField label="Justification / Notes">
              <input type="text" value={reqNotes} onChange={e => setReqNotes(e.target.value)} className="app-input" />
            </FormField>
          </ModalBody>
          <ModalFooter
            right={
              <>
                <Button variant="secondary" onClick={() => setIsReqModalOpen(false)}>Cancel</Button>
                <Button type="submit" variant="primary" disabled={busy}>
                  {busy ? 'Submitting…' : 'Submit Requisition'}
                </Button>
              </>
            }
          />
        </form>
      </ModalShell>

      {/* CONVERT REQUISITION TO PO */}
      <ModalShell open={Boolean(convertTarget)} onClose={() => setConvertTarget(null)} size="md">
        <ModalHeader
          title={`Convert ${convertTarget?.requisitionNumber ?? ''} to Purchase Order`}
          icon={<FilePlus className="h-4 w-4" />}
          onClose={() => setConvertTarget(null)}
        />
        {convertTarget && (
          <form onSubmit={handleConvertRequisition} className="flex min-h-0 flex-1 flex-col">
            <ModalBody className="space-y-4">
              <FormField label="Supplier" required>
                <select value={convertVendorId} onChange={e => setConvertVendorId(Number(e.target.value))} className="app-input" required>
                  <option value={0}>Select supplier…</option>
                  {vendors.map(v => (
                    <option key={v.id} value={v.id}>{v.companyName}</option>
                  ))}
                </select>
              </FormField>
              <p className="text-2xs text-slate-500">
                The approved requisition lines are copied onto a new open purchase order. Rates fall back to each line&apos;s estimated unit cost.
              </p>
            </ModalBody>
            <ModalFooter
              right={
                <>
                  <Button variant="secondary" onClick={() => setConvertTarget(null)}>Cancel</Button>
                  <Button type="submit" variant="primary" disabled={busy || !convertVendorId}>
                    {busy ? 'Converting…' : 'Create Purchase Order'}
                  </Button>
                </>
              }
            />
          </form>
        )}
      </ModalShell>

      {/* RECORD GOODS RECEIPT */}
      <ModalShell open={isGrModalOpen} onClose={() => setIsGrModalOpen(false)} size="md">
        <ModalHeader
          title="Record Goods Receipt"
          icon={<PackageCheck className="h-4 w-4" />}
          tone="emerald"
          onClose={() => setIsGrModalOpen(false)}
        />
        <form onSubmit={handleGoodsReceiptSubmit} className="flex min-h-0 flex-1 flex-col">
          <ModalBody className="space-y-4">
            <FormField label="Open Purchase Order" required>
              <select value={grPoId} onChange={e => setGrPoId(Number(e.target.value))} className="app-input" required>
                <option value={0}>Select purchase order…</option>
                {purchaseOrders
                  .filter(p => p.status !== 'closed' && p.status !== 'cancelled')
                  .map(p => (
                    <option key={p.id} value={p.id}>
                      {p.poNumber} · {p.vendorName} · {formatCurrency(p.total, currency)}
                    </option>
                  ))}
              </select>
            </FormField>
            <FormField label="Receipt Notes">
              <input type="text" value={grNotes} onChange={e => setGrNotes(e.target.value)} className="app-input" placeholder="Delivery note, condition, short-shipped lines…" />
            </FormField>
            <p className="text-2xs text-slate-500">
              Remaining open quantities are received into stock with no journal entry. The supplier bill is posted separately.
            </p>
          </ModalBody>
          <ModalFooter
            right={
              <>
                <Button variant="secondary" onClick={() => setIsGrModalOpen(false)}>Cancel</Button>
                <Button type="submit" variant="emerald" disabled={busy || !grPoId}>
                  {busy ? 'Recording…' : 'Post Receipt'}
                </Button>
              </>
            }
          />
        </form>
      </ModalShell>

      {matchModalBill && (
        <ThreeWayMatchInspectionModal
          bill={matchModalBill}
          isOpen={true}
          onClose={() => setMatchModalBill(null)}
          onSuccess={() => { setMatchModalBill(null); void loadData(); }}
        />
      )}

      {isBatchPayModalOpen && (
        <BatchPaymentRunModal
          isOpen={isBatchPayModalOpen}
          onClose={() => setIsBatchPayModalOpen(false)}
          onSuccess={() => { setIsBatchPayModalOpen(false); void loadData(); }}
          bills={bills}
        />
      )}
      <TransactionDetailDrawer
        open={Boolean(detailBill)}
        onClose={() => setDetailBill(null)}
        backLabel="Bills"
        title={detailBill ? `Bill ${detailBill.billNumber}` : 'Bill'}
        number={detailBill?.billNumber}
        typeLabel="Purchase Bill"
        subtitle={detailBill ? `${detailBill.vendorName || 'Vendor'} · Issued ${detailBill.billDate} · Due ${detailBill.dueDate || '—'}` : undefined}
        onPrint={
          detailBill
            ? () => void openDocumentPreviewFor('bill', Number(detailBill.id), 'Unable to load bill preview')
            : undefined
        }
        sendPayload={
          detailBill
            ? {
                documentType: 'Vendor Bill',
                documentNumber: detailBill.billNumber,
                documentKind: 'bill',
                documentId: detailBill.id,
                vendorId: detailBill.vendorId,
                sourceModule: 'bills_drawer',
                recipientName: detailBill.vendorName || undefined,
                recipientEmail: vendors.find(v => v.id === detailBill.vendorId)?.email || undefined,
                recipientPhone: vendors.find(v => v.id === detailBill.vendorId)?.phone || undefined,
                amountLabel: formatCurrency(detailBill.total, currency),
                statusLabel: detailBill.status,
                dateLabel: detailBill.billDate,
                summaryText: `Balance due: ${formatCurrency(detailBill.balanceDue, currency)} (Due ${detailBill.dueDate || '—'})`,
              }
            : null
        }
        statusBadge={
          detailBill ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-2xs font-bold bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
              {detailBill.status}
            </span>
          ) : null
        }
        sections={detailBill ? buildBillSections(detailBill, currency) : []}
        actions={detailBill ? renderBillActions(detailBill) : null}
        audit={
          <p className="text-2xs text-slate-500">
            Record-scoped audit requires a backend enhancement (see Phase 3A.1); no client-side filtering of the
            company-wide log is performed.
          </p>
        }
      />

      <TransactionDetailDrawer
        open={Boolean(detailBillPayment)}
        onClose={() => setDetailBillPayment(null)}
        backLabel="Payments"
        title={detailBillPayment ? `Supplier Payment ${detailBillPayment.paymentNumber}` : 'Supplier Payment'}
        number={detailBillPayment?.paymentNumber}
        typeLabel="Supplier Payment"
        subtitle={detailBillPayment ? `${detailBillPayment.vendorName || 'Vendor'} · ${detailBillPayment.paymentDate}` : undefined}
        onPrint={
          detailBillPayment
            ? () => void openDocumentPreviewFor('supplier_payment', Number(detailBillPayment.id), 'Unable to load supplier payment preview')
            : undefined
        }
        sendPayload={
          detailBillPayment
            ? {
                documentType: 'Remittance Advice',
                documentNumber: detailBillPayment.paymentNumber,
                vendorId: detailBillPayment.vendorId,
                sourceModule: 'bill_payment_drawer',
                recipientName: detailBillPayment.vendorName || undefined,
                recipientEmail: vendors.find(v => v.id === detailBillPayment.vendorId)?.email || undefined,
                recipientPhone: vendors.find(v => v.id === detailBillPayment.vendorId)?.phone || undefined,
                amountLabel: formatCurrency(Number(detailBillPayment.amount || 0), currency),
                statusLabel: detailBillPayment.isVoided ? 'Voided' : 'Posted',
                dateLabel: detailBillPayment.paymentDate,
              }
            : null
        }
        statusBadge={
          detailBillPayment ? (
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-2xs font-bold ${
                detailBillPayment.isVoided
                  ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
              }`}
            >
              {detailBillPayment.isVoided ? 'voided' : 'posted'}
            </span>
          ) : null
        }
        sections={detailBillPayment ? buildBillPaymentSections(detailBillPayment, currency) : []}
        actions={detailBillPayment ? renderBillPaymentActions(detailBillPayment) : null}
        audit={
          <p className="text-2xs text-slate-500">
            Record-scoped audit requires a backend enhancement (see Phase 3A.1).
          </p>
        }
      />

      <TransactionDetailDrawer
        open={Boolean(detailPo)}
        onClose={() => setDetailPo(null)}
        backLabel="Purchase Orders"
        title={detailPo ? `Purchase Order ${detailPo.poNumber}` : 'Purchase Order'}
        number={detailPo?.poNumber}
        typeLabel="Purchase Order"
        subtitle={detailPo ? `${detailPo.vendorName || 'Vendor'} · Order date ${detailPo.poDate}${detailPo.expectedDate ? ` · Expected ${detailPo.expectedDate}` : ''}` : undefined}
        onPrint={
          detailPo
            ? () => void openDocumentPreviewFor('purchase_order', Number(detailPo.id), 'Unable to load purchase order preview')
            : undefined
        }
        sendPayload={
          detailPo
            ? {
                documentType: 'Purchase Order',
                documentNumber: detailPo.poNumber,
                documentKind: 'purchase_order',
                documentId: detailPo.id,
                vendorId: detailPo.vendorId,
                sourceModule: 'bills_po_drawer',
                recipientName: detailPo.vendorName || undefined,
                recipientEmail: vendors.find(v => v.id === detailPo.vendorId)?.email || '',
                recipientPhone: vendors.find(v => v.id === detailPo.vendorId)?.phone || '',
                amountLabel: formatCurrency(Number(detailPo.total || 0), currency),
                statusLabel: detailPo.status,
                dateLabel: detailPo.poDate,
                summaryText: Array.isArray(detailPo.lines) && detailPo.lines.length > 0
                  ? `Order lines (${detailPo.lines.length}):\n${detailPo.lines.map((l: any, i: number) => `${i + 1}. ${l.description || l.itemName} — Qty ${l.quantity} × ${formatCurrency(Number(l.unitCost || 0), currency)}`).join('\n')}`
                  : detailPo.memo || undefined,
              }
            : null
        }
        statusBadge={
          detailPo ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-2xs font-bold uppercase text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
              {detailPo.status}
            </span>
          ) : null
        }
        actions={
          detailPo && canWrite && detailPo.status !== 'closed' && detailPo.status !== 'cancelled' ? (
            <>
              <button
                type="button"
                onClick={async () => {
                  const po = detailPo;
                  setBusy(true);
                  setErrorMsg(null);
                  try {
                    const res = await commercialApi.receivePurchaseOrder(po.id, {});
                    triggerShortcutNotice(`Received ${po.poNumber} -> Bill ${res.bill?.billNumber}`);
                    setDetailPo(null);
                    await loadData();
                  } catch (err: any) {
                    setErrorMsg(err?.message);
                    triggerShortcutNotice(err?.message || 'Receive failed', 'error');
                  } finally {
                    setBusy(false);
                  }
                }}
                className="btn btn-emerald btn-sm"
              >
                <PackageCheck className="h-3.5 w-3.5" /> Receive to Bill
              </button>
              <button
                type="button"
                onClick={async () => {
                  const po = detailPo;
                  setBusy(true);
                  setErrorMsg(null);
                  try {
                    const res = await commercialApi.createBillFromPurchaseOrder(po.id, {});
                    triggerShortcutNotice(`Billed ${po.poNumber} -> Bill ${res.bill?.billNumber || ''} (3-way match)`);
                    setDetailPo(null);
                    await loadData();
                  } catch (err: any) {
                    setErrorMsg(err?.message);
                    triggerShortcutNotice(err?.message || 'Could not bill this purchase order', 'error');
                  } finally {
                    setBusy(false);
                  }
                }}
                className="btn btn-secondary btn-sm"
              >
                3-Way Match Bill
              </button>
            </>
          ) : null
        }
        sections={
          detailPo
            ? [
                {
                  key: 'lines',
                  title: 'Purchase order items',
                  content:
                    Array.isArray(detailPo.lines) && detailPo.lines.length > 0 ? (
                      isBillsMobile ? (
                        <div className="record-card-list">
                          {detailPo.lines.map((l: any, idx: number) => (
                            <MobileRecordCard
                              key={l.id ?? idx}
                              title={l.description || l.itemName || 'Line item'}
                              subtitle={`Line #${idx + 1}`}
                              amount={formatCurrency(Number(l.lineTotal ?? Number(l.quantity || 0) * Number(l.unitCost || 0)), currency)}
                              fields={[
                                { label: 'Qty', value: Number(l.quantity || 0), mono: true },
                                { label: 'Unit Cost', value: formatCurrency(Number(l.unitCost || 0), currency), mono: true },
                              ]}
                            />
                          ))}
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="data-table data-table-compact">
                            <thead>
                              <tr>
                                <th className="w-10">SN</th>
                                <th>Description</th>
                                <th className="text-right">Qty</th>
                                <th className="text-right">Unit Cost</th>
                                <th className="text-right">Amount</th>
                              </tr>
                            </thead>
                            <tbody className="font-mono">
                              {detailPo.lines.map((l: any, idx: number) => (
                                <tr key={l.id ?? idx}>
                                  <td className="text-slate-500">{idx + 1}</td>
                                  <td className="font-sans font-semibold text-slate-900 dark:text-white">{l.description || l.itemName || 'Line item'}</td>
                                  <td className="text-right tabular-nums">{Number(l.quantity || 0)}</td>
                                  <td className="text-right tabular-nums">{formatCurrency(Number(l.unitCost || 0), currency)}</td>
                                  <td className="text-right font-bold tabular-nums">
                                    {formatCurrency(Number(l.lineTotal ?? Number(l.quantity || 0) * Number(l.unitCost || 0)), currency)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )
                    ) : (
                      <p className="text-xs text-slate-500">Order total {formatCurrency(Number(detailPo.total || 0), currency)} — no itemized line snapshot attached.</p>
                    ),
                },
                {
                  key: 'vendor',
                  title: 'Supplier',
                  fields: [
                    { label: 'Vendor', value: detailPo.vendorName || '—', span: 2 },
                    { label: 'Email', value: vendors.find(v => v.id === detailPo.vendorId)?.email || '—', span: 2 },
                    { label: 'Phone', value: vendors.find(v => v.id === detailPo.vendorId)?.phone || '—', span: 2 },
                  ],
                },
                {
                  key: 'amounts',
                  title: 'Commercial & totals',
                  fields: [
                    { label: 'PO Date', value: detailPo.poDate || '—', mono: true },
                    { label: 'Expected', value: detailPo.expectedDate || '—', mono: true },
                    { label: 'Status', value: String(detailPo.status || '—').toUpperCase() },
                    { label: 'Total', value: formatCurrency(Number(detailPo.total || 0), currency), mono: true, tone: 'teal' },
                    ...(detailPo.memo ? [{ label: 'Memo', value: detailPo.memo, span: 2 as const }] : []),
                  ],
                },
              ]
            : []
        }
      />

      {billContextMenu && (
        <TransactionContextMenu
          actions={billContextMenu.resolved}
          point={billContextMenu.point}
          label="Actions"
          executionContext={billContextMenu.ctx}
          idempotencyRecordKey={billContextMenu.record.id}
          notify={(m, t) => triggerShortcutNotice(m, t)}
          onClose={() => setBillContextMenu(null)}
          onExecuteAction={async (action) => {
            const def = action.definition;
            const ctx = billContextMenu.ctx;
            if (def.confirmation) {
              const conf = typeof def.confirmation === 'function' ? def.confirmation(ctx, def) : def.confirmation;
              if (conf) {
                const res = await confirmActionModal(conf);
                if (!res.confirmed) return;
                if (typeof def.execute === 'function') {
                  await def.execute(ctx, { notify: (m, t) => triggerShortcutNotice(m, t), reason: res.reason });
                }
                return;
              }
            }
            if (typeof def.execute === 'function') {
              await def.execute(ctx, { notify: (m, t) => triggerShortcutNotice(m, t) });
            }
          }}
        />
      )}
      <div className="mt-4">
        <AiAssistPanel
          title={`Prime Intelligence — ${activeTab === 'purchaseOrders' ? 'Purchase Orders' : activeTab === 'payments' ? 'Bill Payments' : 'Supplier Bills & AP'}`}
          moduleName={activeTab === 'purchaseOrders' ? 'purchase_orders' : activeTab === 'payments' ? 'bill_payments' : 'bills'}
          entityType={detailBill?.id ? 'bill' : detailPo?.id ? 'purchase_order' : undefined}
          entityId={detailBill?.id ?? detailPo?.id}
          context={
            detailBill?.id
              ? `Bill ${detailBill.billNumber || `#${detailBill.id}`}`
              : detailPo?.id
                ? `Purchase Order ${detailPo.poNumber || `#${detailPo.id}`}`
                : `Purchasing workspace (${activeTab})`
          }
          suggestions={[
            'Summarize supplier bills due and AP ageing',
            'Check cash balance before paying overdue bills',
            'Highlight raw material price increases or shortages',
          ]}
        />
      </div>
    </PageShell>
  );
};
