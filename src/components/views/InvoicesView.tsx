import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { downloadSafeCsv } from '../../utils/csv';
import { excelApi } from '../../services/excelApi';
import { useAuth } from '../../context/AuthContext';
import { ACCOUNTING_UPDATED_EVENT, accountingApi, ApiAccount } from '../../services/accountingApi';
import { ApiCustomer, ApiInvoice, commercialApi } from '../../services/commercialApi';
import { deliveryApi } from '../../services/v2Api';
import { requestJson } from '../../services/http';
import {
  OPEN_INVOICE_EVENT,
  OPEN_VIEW_TAB_EVENT,
  consumePendingInvoiceTarget,
  consumePendingViewTabTarget,
  openInvoiceRecord,
  type InvoiceOpenTarget,
  type ViewTabTarget,
} from '../../services/recordNavigation';
import { parseWorkspaceLocation } from '../../routing/workspaceRoutes';
import { useFxRates } from '../../hooks/useFxRates';
import { Pagination, pageSlice } from '../common/Pagination';
import { FinancialDataNotice } from '../common/FinancialDataNotice';
import { resolveFinancialFigureState } from '../common/financialDataState';
import { documentsApi } from '../../services/documentsApi';
import { DocumentPreviewKind, mapApiPreviewToModel } from '../../types/documents';
import { mapPreviewModelToPrimeDoc } from '../../pdf/previewModelMapper';
import { formatCurrency } from '../../utils/currency';
import {
  appDialog,
  confirmActionModal,
  ResponsiveCardSortBar,
  ResponsiveDetailSheet,
  ResponsiveTableCard,
  formatShortCardDate,
  type ResponsiveSortDirection,
  type ResponsiveTableRowDetails,
  type ResponsiveTableSortOption,
} from '../../design-system';
import { RecordNumberLink } from '../common/RecordNumberLink';
import { TableSelectionBar } from '../common/TableSelectionBar';
import { FinancialAccountSelector, useFinancialAccounts, type FinancialCategoryKey } from '../common/FinancialAccountSelector';
import {
  Button,
  CompactSelectAllBar,
  CompactStatusPill,
  CompactTransactionCard,
  FormField,
  InlineAlert,
  LoadingState,
  MetricTile,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  PageHeader,
  PageShell,
  StatusBadge,
  Tabs,
  formatCompactTxnDate,
  type CompactAmountTone,
} from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { AdvancedActionsMenu } from '../actions/AdvancedActionsMenu';
import { resolveActions, isActionExecutable } from '../../actions/evaluateActions';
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
import {
  FileText,
  FileCheck2,
  Plus,
  Search,
  Printer,
  DollarSign,
  CheckCircle2,
  Clock,
  ArrowRight,
  Copy,
  X,
  ArrowUpDown,
  Ban,
  Mail,
  Repeat,
  Play,
  CreditCard,
  Loader2,
  Lock,
  Eye,
  Wallet,
  Scissors,
  ShieldAlert,
  Download,
  BookOpen,
  Layers,
  Truck,
} from 'lucide-react';
import { downloadPrimeDocumentLazy } from '../../pdf/lazyDownload';
import { getStoredCompanyConfig } from '../../pdf/templateSettings';
import { ApplyCustomerDepositModal } from '../modals/ApplyCustomerDepositModal';
import { WriteOffBalanceModal } from '../modals/WriteOffBalanceModal';
import { InvoiceDetailsWorkspace } from './InvoiceDetailsWorkspace';
import { ReceiptDetailsWorkspace } from '../documents/ReceiptDetailsWorkspace';
import { CreditNoteDetailsWorkspace } from '../documents/CreditNoteDetailsWorkspace';
import { SendDocumentModal, type SendDocumentPayload } from '../modals/SendDocumentModal';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';

type SalesTab = 'invoices' | 'payments' | 'creditMemos' | 'estimates' | 'recurring' | 'collections';

interface PaymentLike {
  id: number;
  paymentNumber: string;
  customerId?: number | null;
  customerName: string;
  paymentDate: string;
  paymentMethod: string;
  depositAccountId?: number | null;
  depositAccountName?: string;
  amount: number;
  isVoided?: boolean;
  allocations?: Array<{ invoiceId?: number; invoiceNumber: string; amount: number }>;
  createdBy?: string | null;
  createdAt?: string | null;
  reversedBy?: string | null;
  reversedAt?: string | null;
}

interface CustomerPaymentsTableProps {
  payments: PaymentLike[];
  currency: string;
  authenticated: boolean;
  permissions: string[];
  role: string | null;
  companyId: number | null;
  canWrite: boolean;
  highlightedId?: number | null;
  headerAction?: React.ReactNode;
  onPreview: (id: number) => void;
  onOpenWorkspace?: (id: number) => void;
  onOpenCustomer: (customerId: number) => void;
  onOpenInvoiceNumber?: (target: { invoiceId?: number; invoiceNumber: string }) => void;
  reload: () => Promise<void> | void;
  notify: (message: string, tone?: 'success' | 'error' | 'warning' | 'info') => void;
}

const paymentRef = (p: PaymentLike) =>
  createTransactionRef(p, {
    moduleKey: 'payments',
    entityType: 'customer_payment',
    id: (x) => x.id,
    number: (x) => x.paymentNumber,
    status: (x) => (x.isVoided ? 'voided' : 'posted'),
  });

const allocatedOf = (p: PaymentLike) => (p.allocations || []).reduce((s, a) => s + Number(a.amount || 0), 0);

function buildPaymentSections(
  p: PaymentLike,
  currency: string,
  onOpenInvoice?: (target: { invoiceId?: number; invoiceNumber: string }) => void
): DetailSection[] {
  const allocated = allocatedOf(p);
  const unallocated = Number(p.amount || 0) - allocated;
  const sections: DetailSection[] = [
    {
      key: 'payment',
      title: 'Payment',
      fields: [
        { label: 'Payment #', value: p.paymentNumber, mono: true },
        { label: 'Date', value: p.paymentDate, mono: true },
        { label: 'Customer', value: p.customerName },
        { label: 'Method', value: p.paymentMethod },
        { label: 'Deposit account', value: p.depositAccountName || (p.depositAccountId ? `#${p.depositAccountId}` : '—') },
        { label: 'Amount', value: formatCurrency(Number(p.amount || 0), currency), mono: true, tone: 'emerald' },
        { label: 'Status', value: p.isVoided ? 'Voided' : 'Posted' },
        { label: 'Allocated', value: formatCurrency(allocated, currency), mono: true },
        { label: 'Unallocated', value: formatCurrency(unallocated, currency), mono: true, tone: unallocated > 0 ? 'amber' : 'default' },
      ],
    },
    {
      key: 'allocations',
      title: 'Linked invoices & allocations',
      content:
        p.allocations && p.allocations.length > 0 ? (
          <table className="data-table data-table-compact">
            <thead>
              <tr>
                <th>Invoice</th>
                <th className="text-right">Allocated</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {p.allocations.map((a, i) => (
                <tr key={`${a.invoiceNumber}-${i}`}>
                  <td className="font-sans">
                    {onOpenInvoice ? (
                      <RecordNumberLink
                        number={a.invoiceNumber}
                        onClick={() => onOpenInvoice({ invoiceId: a.invoiceId, invoiceNumber: a.invoiceNumber })}
                      />
                    ) : (
                      a.invoiceNumber
                    )}
                  </td>
                  <td className="text-right tabular-nums">{formatCurrency(Number(a.amount || 0), currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-2xs text-slate-400">Unapplied / Prepayment (no linked invoices).</p>
        ),
    },
    {
      key: 'meta',
      title: 'Record keeping',
      fields: [
        { label: 'Created by', value: p.createdBy || '—' },
        { label: 'Created at', value: p.createdAt || '—' },
        ...(p.isVoided
          ? [
              { label: 'Reversed by', value: p.reversedBy || '—' },
              { label: 'Reversed at', value: p.reversedAt || '—' },
            ]
          : []),
      ],
    },
  ];
  return sections;
}

export interface InvoicePartyDisplay {
  parentCustomer: string;
  departmentBranch: string | null;
  branchAccountCode: string | null;
}

/** Shown in the Department column when billed directly to the main (head-office) account. */
export const HEAD_OFFICE_DEPARTMENT_LABEL = 'Head Office';

function extractBranchTagFromNotes(notes?: string | null): string | null {
  if (!notes) return null;
  const match = String(notes).match(/\[Branch:\s*([^\]]+)\]/i);
  const name = match?.[1]?.trim();
  return name ? name : null;
}

export function resolveInvoicePartyDisplay(
  inv: ApiInvoice,
  customers?: ApiCustomer[]
): InvoicePartyDisplay {
  const cust = customers?.find((c) => Number(c.id) === Number(inv.customerId));
  const parentFromRow = inv.parentSchoolName || cust?.parentSchoolName || null;
  const parentCustomer = (parentFromRow || inv.customerName || '—').trim();

  const noteBranch = extractBranchTagFromNotes(inv.notes);
  const isDeptRole =
    inv.accountRole === 'department' ||
    inv.accountRole === 'legacy_sub' ||
    cust?.accountRole === 'department' ||
    cust?.accountRole === 'legacy_sub';

  const deptFromAccount =
    inv.departmentName ||
    (parentFromRow && parentFromRow.toLowerCase() !== (inv.customerName || '').toLowerCase()
      ? inv.customerName
      : isDeptRole
        ? cust?.companyName || cust?.name || inv.customerName
        : null);

  const branchFromRow = inv.branchName || noteBranch || null;

  const resolvedDepartmentBranch =
    branchFromRow && deptFromAccount && branchFromRow.toLowerCase() !== deptFromAccount.toLowerCase()
      ? `${deptFromAccount} · ${branchFromRow}`
      : branchFromRow || deptFromAccount || null;

  // No department/branch resolved and not a department sub-account: billed to the head office.
  const departmentBranch =
    resolvedDepartmentBranch || (isDeptRole ? null : HEAD_OFFICE_DEPARTMENT_LABEL);

  const branchAccountCode =
    inv.branchCode ||
    inv.branchAccountCode ||
    inv.departmentCode ||
    cust?.departmentCode ||
    (resolvedDepartmentBranch ? inv.customerCode || cust?.customerCode || null : null) ||
    null;

  return {
    parentCustomer,
    departmentBranch: departmentBranch ? departmentBranch.trim() : null,
    branchAccountCode: branchAccountCode ? String(branchAccountCode).trim() : null,
  };
}

function buildInvoiceSections(
  inv: ApiInvoice,
  currency: string,
  payments: PaymentLike[],
  onOpenPayment?: (p: PaymentLike) => void,
  customers?: ApiCustomer[]
): DetailSection[] {
  const linked = payments.filter(
    (p) => !p.isVoided && (p.allocations || []).some((a) => a.invoiceNumber === inv.invoiceNumber)
  );
  const party = resolveInvoicePartyDisplay(inv, customers);
  const sections: DetailSection[] = [
    {
      key: 'doc',
      title: 'Document',
      fields: [
        { label: 'Document #', value: inv.invoiceNumber, mono: true },
        { label: 'Customer', value: party.parentCustomer },
        ...(party.departmentBranch
          ? [{ label: 'Department', value: party.departmentBranch }]
          : []),
        ...(party.branchAccountCode
          ? [{ label: 'Branch Account', value: party.branchAccountCode, mono: true }]
          : []),
        { label: 'Invoice date', value: inv.invoiceDate, mono: true },
        { label: 'Due date', value: inv.dueDate, mono: true },
        { label: 'Type', value: inv.isSalesReceipt ? 'Sales Receipt' : 'Invoice' },
        { label: 'Status', value: inv.status },
        { label: 'Currency', value: inv.currencyCode || currency },
      ],
    },
    {
      key: 'amounts',
      title: 'Amounts',
      fields: [
        { label: 'Total', value: formatCurrency(inv.total, currency), mono: true },
        { label: 'Amount paid', value: formatCurrency(inv.amountPaid, currency), mono: true, tone: 'emerald' },
        { label: 'Balance due', value: formatCurrency(inv.balanceDue, currency), mono: true, tone: 'teal' },
      ],
    },
    {
      key: 'payments',
      title: 'Linked payments',
      content:
        linked.length > 0 ? (
          <table className="data-table data-table-compact">
            <thead>
              <tr>
                <th>Payment</th>
                <th>Date</th>
                <th className="text-right">Allocated</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {linked.map((p) => (
                <tr key={p.id}>
                  <td className="font-sans">
                    {onOpenPayment ? (
                      <RecordNumberLink number={p.paymentNumber} onClick={() => onOpenPayment(p)} />
                    ) : (
                      p.paymentNumber
                    )}
                  </td>
                  <td>{p.paymentDate}</td>
                  <td className="text-right tabular-nums">
                    {formatCurrency((p.allocations || []).filter((a) => a.invoiceNumber === inv.invoiceNumber).reduce((s, a) => s + Number(a.amount || 0), 0), currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-2xs text-slate-400">No linked payments.</p>
        ),
    },
  ];
  return sections;
}

function CustomerPaymentsInner({
  payments,
  currency,
  authenticated,
  permissions,
  role,
  companyId,
  canWrite,
  highlightedId = null,
  headerAction,
  onPreview,
  onOpenWorkspace,
  onOpenCustomer,
  onOpenInvoiceNumber,
  reload,
  notify,
}: CustomerPaymentsTableProps) {
  const { width } = useResponsiveHeader();
  const isCompactCardLayout = width < 1200;
  const selection = useTransactionSelection();
  const [paymentSearch, setPaymentSearch] = useState('');
  const [paymentSort, setPaymentSort] = useState<'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc' | 'number_asc'>('date_desc');
  const filteredPayments = useMemo(() => {
    const q = paymentSearch.trim().toLowerCase();
    const filtered = payments.filter((p) => {
      if (!q) return true;
      const haystack = [
        p.paymentNumber,
        p.customerName,
        p.paymentMethod,
        p.depositAccountName || '',
        ...(p.allocations || []).map((a) => a.invoiceNumber),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
    return [...filtered].sort((a, b) => {
      if (paymentSort === 'date_asc') return String(a.paymentDate || '').localeCompare(String(b.paymentDate || ''));
      if (paymentSort === 'amount_desc') return Number(b.amount || 0) - Number(a.amount || 0);
      if (paymentSort === 'amount_asc') return Number(a.amount || 0) - Number(b.amount || 0);
      if (paymentSort === 'number_asc') return String(a.paymentNumber || '').localeCompare(String(b.paymentNumber || ''));
      return String(b.paymentDate || '').localeCompare(String(a.paymentDate || ''));
    });
  }, [payments, paymentSearch, paymentSort]);
  const [detail, setDetail] = useState<PaymentLike | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    point: { x: number; y: number };
    payment: PaymentLike;
    resolved: ResolvedAdvancedAction<PaymentLike>[];
    ctx: ActionEligibilityContext<PaymentLike>;
  } | null>(null);

  useEffect(() => {
    selection.setOrderedIds(filteredPayments.map((p) => p.id));
  }, [filteredPayments, selection]);

  const ctxFor = useCallback(
    (p: PaymentLike): ActionEligibilityContext<PaymentLike> => ({
      authenticated,
      permissions,
      role,
      companyId,
      moduleKey: 'payments',
      entityType: 'customer_payment',
      record: p,
      recordStatus: p.isVoided ? 'voided' : 'posted',
    }),
    [authenticated, permissions, role, companyId]
  );

  const buildActions = useCallback(
    (p: PaymentLike): AdvancedActionDefinition<PaymentLike>[] => {
      const defs: AdvancedActionDefinition<PaymentLike>[] = [
        {
          id: 'view',
          label: 'View Payment',
          icon: <Eye className="w-3.5 h-3.5" />,
          group: 'view',
          groupLabel: 'Payment',
          requiredPermission: 'invoices:read',
          execute: async () => setDetail(p),
        },
        {
          id: 'copy-ref',
          label: 'Copy Payment Reference',
          icon: <Copy className="w-3.5 h-3.5" />,
          group: 'admin',
          groupLabel: 'Other',
          requiredPermission: 'invoices:read',
          execute: async () => {
            await navigator.clipboard?.writeText(p.paymentNumber);
            notify(`Copied ${p.paymentNumber}`);
          },
        },
        {
          id: 'preview',
          label: 'Preview Receipt',
          icon: <Printer className="w-3.5 h-3.5" />,
          group: 'documents',
          groupLabel: 'Documents',
          requiredPermission: 'invoices:read',
          execute: async () => onPreview(p.id),
        },
        {
          id: 'view-allocations',
          label: 'View Allocations',
          icon: <Layers className="w-3.5 h-3.5" />,
          group: 'investigate',
          groupLabel: 'Investigation',
          requiredPermission: 'invoices:read',
          execute: async () => setDetail(p),
        },
      ];
      if (p.customerId != null) {
        defs.push({
          id: 'open-customer',
          label: 'Open Customer Ledger',
          icon: <BookOpen className="w-3.5 h-3.5" />,
          group: 'navigation',
          groupLabel: 'Navigation',
          requiredPermission: 'invoices:read',
          execute: async () => onOpenCustomer(p.customerId as number),
        });
      }
      defs.push({
        id: 'audit',
        label: 'View Audit History',
        icon: <BookOpen className="w-3.5 h-3.5" />,
        group: 'investigate',
        groupLabel: 'Investigation',
        requiredPermission: 'audit:read',
        execute: async () => setDetail(p),
      });
      if (canWrite && !p.isVoided) {
        defs.push({
          id: 'void',
          label: 'Void Payment (Reverse GL)',
          icon: <Ban className="w-3.5 h-3.5 text-rose-600" />,
          group: 'danger',
          groupLabel: 'Sensitive operations',
          destructive: true,
          risk: 'destructive',
          requiredPermission: 'invoices:write',
          confirmation: {
            title: `Void ${p.paymentNumber}`,
            message: 'Void this customer payment and reverse its GL impact using the existing authorized workflow?',
            confirmLabel: 'Void',
            destructive: true,
            requireReason: true,
            reasonLabel: 'Void reason',
          },
          execute: async (_ctx, helpers) => {
            await commercialApi.voidPayment(p.id, helpers.reason || 'Voided by user');
            notify(`Voided payment ${p.paymentNumber} & reversed GL`);
            await reload();
          },
        });
      }
      return defs;
    },
    [canWrite, notify, onOpenCustomer, onPreview, reload]
  );

  const detailRef = useMemo(() => (detail ? paymentRef(detail) : null), [detail]);
  const audit = useTransactionAudit(undefined, detailRef, Boolean(detail));
  const canReadAudit = permissions.includes('audit:read');
  const allSelected = filteredPayments.length > 0 && filteredPayments.every((p) => selection.isSelected(p.id));
  const selected = filteredPayments.filter((p) => selection.isSelected(p.id));

  const exportSelected = () => {
    downloadSafeCsv(
      'customer-payments-selection.csv',
      ['Payment', 'Customer', 'Date', 'Method', 'Amount', 'Allocated', 'Status'],
      selected.map((p) => [
        p.paymentNumber,
        p.customerName,
        p.paymentDate,
        p.paymentMethod,
        p.amount,
        allocatedOf(p),
        p.isVoided ? 'Voided' : 'Posted',
      ])
    );
    notify(`Exported ${selected.length} payment(s)`);
  };

  return (
    <>
      <TableSelectionBar
        count={selected.length}
        onExportCsv={exportSelected}
        onClear={() => selection.clear()}
        className="mx-1"
      />

      <div className={`surface overflow-hidden ${isCompactCardLayout ? 'mb-3' : ''}`}>
        <div className="register-toolbar register-toolbar-nowrap justify-between gap-3">
          <span className="section-title min-w-0 truncate whitespace-nowrap">Customer Payments &amp; Allocations</span>
          <div className="flex min-w-0 flex-nowrap items-center gap-2">
            <div className="relative w-64 min-w-44">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" strokeWidth={1.75} aria-hidden="true" />
              <input
                type="text"
                value={paymentSearch}
                onChange={(e) => setPaymentSearch(e.target.value)}
                placeholder="Search payment #, customer, method..."
                aria-label="Search payments"
                className="app-input pl-9"
              />
            </div>
            <div className="w-44 min-w-28">
              <select
                aria-label="Sort payments"
                value={paymentSort}
                onChange={(e) => setPaymentSort(e.target.value as typeof paymentSort)}
                className="app-input"
              >
                <option value="date_desc">Date (Newest)</option>
                <option value="date_asc">Date (Oldest)</option>
                <option value="amount_desc">Amount (High–Low)</option>
                <option value="amount_asc">Amount (Low–High)</option>
                <option value="number_asc">Payment # (A–Z)</option>
              </select>
            </div>
            {headerAction}
          </div>
        </div>
        {!isCompactCardLayout && (
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th className="w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all payments"
                    checked={allSelected}
                    onChange={() => (allSelected ? selection.clear() : selection.selectAll(filteredPayments.map((p) => p.id)))}
                  />
                </th>
                <th>PAYMENT #</th>
                <th>CUSTOMER</th>
                <th>DATE</th>
                <th className="hidden min-[900px]:table-cell">METHOD / DEPOSIT ACCT</th>
                <th className="hidden min-[900px]:table-cell">APPLIED INVOICES</th>
                <th className="text-right">AMOUNT</th>
                <th className="text-center">STATUS</th>
                <th className="text-right">ACTIONS</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {filteredPayments.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-slate-500 font-sans">{payments.length === 0 ? 'No payments posted yet.' : 'No payments match your search.'}</td>
                </tr>
              ) : (
                filteredPayments.map((p) => {
                  const ctx = ctxFor(p);
                  const resolved = resolveActions(buildActions(p), ctx);
                  const isSelected = selection.isSelected(p.id);
                  const isHighlighted = highlightedId === p.id;
                  return (
                    <tr
                      key={p.id}
                      data-record-id={`payment-${p.id}`}
                      data-highlighted={isHighlighted ? 'true' : undefined}
                      onClick={() => (onOpenWorkspace ? onOpenWorkspace(p.id) : setDetail(p))}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setContextMenu({ point: { x: e.clientX, y: e.clientY }, payment: p, resolved, ctx });
                      }}
                      className={`cursor-pointer transition-colors hover:bg-slate-50 dark:hover:bg-slate-850/50 ${
                        p.isVoided ? 'opacity-60' : ''
                      } ${isHighlighted ? 'bg-brand-50/95 dark:bg-brand-900/35 ring-2 ring-inset ring-brand-500/80 dark:ring-brand-400/80' : isSelected ? 'bg-blue-50/70 dark:bg-blue-900/20' : ''}`}
                    >
                      <td className="align-top" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select ${p.paymentNumber}`}
                          checked={isSelected}
                          onChange={(e) => selection.toggle(p.id, { shiftKey: (e.nativeEvent as MouseEvent).shiftKey })}
                        />
                      </td>
                      <td className="align-top whitespace-nowrap">
                        <RecordNumberLink
                          number={p.paymentNumber}
                          title={`Inspect payment ${p.paymentNumber}`}
                          onClick={() => (onOpenWorkspace ? onOpenWorkspace(p.id) : setDetail(p))}
                        />
                      </td>
                      <td className="font-sans font-semibold text-slate-900 dark:text-white align-top">{p.customerName}</td>
                      <td className="text-slate-500 align-top whitespace-nowrap">{p.paymentDate}</td>
                      <td className="hidden min-[900px]:table-cell font-sans text-slate-600 dark:text-slate-300 align-top">
                        {p.paymentMethod} · {p.depositAccountName || '—'}
                      </td>
                      <td className="hidden min-[900px]:table-cell font-sans text-slate-600 dark:text-slate-300 align-top">
                        {(p.allocations || []).length === 0 ? (
                          'Unapplied / Prepayment'
                        ) : (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            {(p.allocations || []).map((a, idx) => (
                              <span key={`${a.invoiceNumber}-${idx}`} className="inline-flex items-center gap-1">
                                {onOpenInvoiceNumber ? (
                                  <RecordNumberLink
                                    number={a.invoiceNumber}
                                    onClick={() => onOpenInvoiceNumber({ invoiceId: a.invoiceId, invoiceNumber: a.invoiceNumber })}
                                  />
                                ) : (
                                  <span className="font-mono font-semibold">{a.invoiceNumber}</span>
                                )}
                                <span className="text-slate-400">({formatCurrency(a.amount, currency)})</span>
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="text-right font-bold tabular-nums text-emerald-600 dark:text-emerald-400 align-top">
                        {formatCurrency(p.amount, currency)}
                      </td>
                      <td className="text-center font-sans align-top">
                        <StatusBadge tone={p.isVoided ? 'neutral' : 'success'}>
                          {p.isVoided ? 'Voided' : 'Posted'}
                        </StatusBadge>
                      </td>
                      <td className="text-right font-sans align-top" onClick={(e) => e.stopPropagation()}>
                        {resolved.length > 0 && (
                          <TransactionActionMenu
                            label={`Actions for ${p.paymentNumber}`}
                            actions={resolved}
                            executionContext={ctx}
                            idempotencyRecordKey={p.id}
                            notify={notify}
                          />
                        )}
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

      {isCompactCardLayout && (
        filteredPayments.length === 0 ? (
          <div className="surface py-10 text-center text-xs text-slate-500">
            {payments.length === 0 ? 'No payments posted yet.' : 'No payments match your search.'}
          </div>
        ) : (
          <>
            <CompactSelectAllBar
              checked={allSelected}
              onToggle={() => (allSelected ? selection.clear() : selection.selectAll(filteredPayments.map((p) => p.id)))}
              label="Select all payments"
            />
            <div className="compact-txn-list">
            {filteredPayments.map((p) => {
              const ctx = ctxFor(p);
              const resolved = resolveActions(buildActions(p), ctx);
              const isSelected = selection.isSelected(p.id);
              const isHighlighted = highlightedId === p.id;
              const allocatedList = p.allocations || [];
              const allocationSummary =
                allocatedList.length === 0
                  ? 'Unapplied prepayment'
                  : `Applied ${allocatedList.map((a) => a.invoiceNumber).join(', ')}`;
              return (
                <CompactTransactionCard
                  key={p.id}
                  recordId={`payment-${p.id}`}
                  selected={isSelected}
                  highlighted={isHighlighted}
                  onToggleSelect={() => selection.toggle(p.id)}
                  selectLabel={`Select ${p.paymentNumber}`}
                  muted={Boolean(p.isVoided)}
                  onClick={() => (onOpenWorkspace ? onOpenWorkspace(p.id) : setDetail(p))}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({ point: { x: e.clientX, y: e.clientY }, payment: p, resolved, ctx });
                  }}
                  primaryId={p.paymentNumber}
                  badge={
                    <CompactStatusPill tone={p.isVoided ? 'neutral' : 'paid'}>
                      {p.isVoided ? 'Voided' : 'Posted'}
                    </CompactStatusPill>
                  }
                  amount={formatCurrency(p.amount, currency)}
                  amountTone={p.isVoided ? 'paid' : 'positive'}
                  subtitle={`${p.customerName} · ${p.paymentMethod}${p.depositAccountName ? ` (${p.depositAccountName})` : ''}`}
                  meta={
                    <>
                      <span>{formatCompactTxnDate(p.paymentDate)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{allocationSummary}</span>
                    </>
                  }
                  actions={
                    resolved.length > 0 ? (
                      <TransactionActionMenu
                        label={`Actions for ${p.paymentNumber}`}
                        actions={resolved}
                        executionContext={ctx}
                        idempotencyRecordKey={p.id}
                        notify={notify}
                        triggerVariant="ghost"
                      />
                    ) : undefined
                  }
                />
              );
            })}
            </div>
          </>
        )
      )}

      <TransactionDetailDrawer
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        backLabel="Payments"
        title={detail ? `Payment Receipt ${detail.paymentNumber}` : 'Payment'}
        number={detail?.paymentNumber}
        typeLabel={detail?.paymentMethod}
        subtitle={detail ? `${detail.customerName || 'Customer'} · ${detail.paymentDate}` : undefined}
        onPrint={detail ? () => onPreview(Number(detail.id)) : undefined}
        sendPayload={
          detail
            ? {
                documentType: 'Payment Receipt',
                documentNumber: detail.paymentNumber,
                documentKind: 'payment_receipt',
                documentId: detail.id,
                customerId: detail.customerId ?? undefined,
                sourceModule: 'payments_drawer',
                recipientName: detail.customerName || undefined,
                amountLabel: formatCurrency(detail.amount, currency),
                statusLabel: detail.isVoided ? 'Voided' : 'Posted',
                dateLabel: detail.paymentDate,
                summaryText:
                  (detail.allocations || []).length > 0
                    ? `Applied to: ${(detail.allocations || [])
                        .map((a) => `${a.invoiceNumber} (${formatCurrency(a.amount, currency)})`)
                        .join(', ')}`
                    : `Payment method: ${detail.paymentMethod}`,
              }
            : null
        }
        statusBadge={
          detail ? (
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-2xs font-bold ${
                detail.isVoided
                  ? 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
              }`}
            >
              {detail.isVoided ? 'voided' : 'posted'}
            </span>
          ) : null
        }
        sections={
          detail
            ? buildPaymentSections(
                detail,
                currency,
                onOpenInvoiceNumber
                  ? (target) => {
                      setDetail(null);
                      onOpenInvoiceNumber(target);
                    }
                  : undefined
              )
            : []
        }
        actions={
          detail
            ? (() => {
                const ctx = ctxFor(detail);
                const resolved = resolveActions(buildActions(detail), ctx);
                return resolved.length > 0 ? (
                  <TransactionActionMenu
                    label={`Actions for ${detail.paymentNumber}`}
                    actions={resolved}
                    executionContext={ctx}
                    idempotencyRecordKey={detail.id}
                    notify={notify}
                  />
                ) : null;
              })()
            : null
        }
        audit={
          canReadAudit ? (
            <TransactionAuditTimeline
              entries={audit.entries}
              loading={audit.loading}
              error={audit.error}
              notice={audit.notice}
            />
          ) : (
            <p className="text-2xs text-slate-500">
              You need the <span className="font-mono">audit:read</span> permission to view audit history.
            </p>
          )
        }
      />

      {contextMenu && (
        <TransactionContextMenu
          actions={contextMenu.resolved}
          point={contextMenu.point}
          label={`Actions for ${contextMenu.payment.paymentNumber}`}
          executionContext={contextMenu.ctx}
          idempotencyRecordKey={contextMenu.payment.id}
          notify={notify}
          onClose={() => setContextMenu(null)}
        />
      )}
    </>
  );
}

export const CustomerPaymentsTable: React.FC<CustomerPaymentsTableProps> = (props) => (
  <TransactionSelectionProvider>
    <CustomerPaymentsInner {...props} />
  </TransactionSelectionProvider>
);

interface InvoicesTableProps {
  rows: ApiInvoice[];
  colSpan: number;
  emptyMessage: string;
  renderHeader: () => React.ReactNode;
  renderCells: (inv: ApiInvoice) => React.ReactNode;
  renderMobileCard?: (
    inv: ApiInvoice,
    selectionState: {
      selected: boolean;
      onToggle: (opts?: { shiftKey?: boolean }) => void;
      onOpenSheet: (details: ResponsiveTableRowDetails, triggerEl: HTMLElement | null) => void;
    }
  ) => React.ReactNode;
  onRowClick: (inv: ApiInvoice) => void;
  onRowContextMenu: (inv: ApiInvoice, point: { x: number; y: number }) => void;
  selectedId: number | null;
  highlightedId?: number | null;
  toolbar?: React.ReactNode;
  footer?: React.ReactNode;
  resolveParty?: (inv: ApiInvoice) => InvoicePartyDisplay;
  sortOptions?: ResponsiveTableSortOption[];
  sortKey?: string;
  sortDir?: ResponsiveSortDirection;
  onSortChange?: (key: string, dir: ResponsiveSortDirection) => void;
  sortLabel?: string;
  notify: (message: string, tone?: 'success' | 'error' | 'warning' | 'info') => void;
}

function InvoicesTableInner({
  rows,
  colSpan,
  emptyMessage,
  renderHeader,
  renderCells,
  renderMobileCard,
  onRowClick,
  onRowContextMenu,
  selectedId,
  highlightedId = null,
  toolbar,
  footer,
  resolveParty,
  sortOptions,
  sortKey,
  sortDir = 'desc',
  onSortChange,
  sortLabel = 'Sort invoices',
  notify,
}: InvoicesTableProps) {
  const [sheetDetails, setSheetDetails] = useState<ResponsiveTableRowDetails | null>(null);
  const sheetTriggerRef = useRef<HTMLElement | null>(null);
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
    downloadSafeCsv(
      'invoices-selection.csv',
      ['Document', 'Customer', 'Department', 'Branch Account', 'Date', 'Due', 'Total', 'Balance Due', 'Status'],
      selectedRows.map((r) => {
        const party = resolveParty ? resolveParty(r) : resolveInvoicePartyDisplay(r);
        return [
          r.invoiceNumber,
          party.parentCustomer,
          party.departmentBranch || '',
          party.branchAccountCode || '',
          r.invoiceDate,
          r.dueDate,
          r.total,
          r.balanceDue,
          r.status,
        ];
      })
    );
    notify(`Exported ${selectedRows.length} document(s)`);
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
                  label: 'Select all invoices',
                }}
              />
            ) : (
              rows.length > 0 && (
                <CompactSelectAllBar
                  checked={allSelected}
                  onToggle={() => (allSelected ? selection.clear() : selection.selectAll(rows.map((r) => r.id)))}
                  label="Select all invoices"
                />
              )
            )}
            {rows.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">{emptyMessage}</div>
            ) : (
              <div>
                {rows.map((inv) =>
                  renderMobileCard!(inv, {
                    selected: selection.isSelected(inv.id),
                    onToggle: () => selection.toggle(inv.id),
                    onOpenSheet: openSheet,
                  })
                )}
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
                    aria-label="Select all invoices"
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
                rows.map((inv) => {
                  const isSelected = selection.isSelected(inv.id);
                  const isHighlighted = highlightedId === inv.id;
                  return (
                    <tr
                      key={inv.id}
                      data-record-id={`invoice-${inv.id}`}
                      data-invoice-number={inv.invoiceNumber}
                      data-highlighted={isHighlighted ? 'true' : undefined}
                      onClick={() => onRowClick(inv)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        onRowContextMenu(inv, { x: e.clientX, y: e.clientY });
                      }}
                      className={`cursor-pointer ${
                        inv.status === 'voided' ? 'opacity-60' : ''
                      } ${
                        isHighlighted
                          ? 'bg-brand-50/95 dark:bg-brand-900/35 ring-2 ring-inset ring-brand-500/80 dark:ring-brand-400/80'
                          : isSelected
                          ? 'bg-blue-50/70 dark:bg-blue-900/20'
                          : selectedId === inv.id
                          ? 'bg-blue-50/70 dark:bg-blue-900/20 ring-1 ring-inset ring-blue-200 dark:ring-blue-800'
                          : ''
                      }`}
                    >
                      <td className="align-top" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select ${inv.invoiceNumber}`}
                          checked={isSelected}
                          onChange={(e) => selection.toggle(inv.id, { shiftKey: (e.nativeEvent as MouseEvent).shiftKey })}
                        />
                      </td>
                      {renderCells(inv)}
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

export const InvoicesTable: React.FC<InvoicesTableProps> = (props) => (
  <TransactionSelectionProvider>
    <InvoicesTableInner {...props} />
  </TransactionSelectionProvider>
);

const newIdemKey = (): string => `idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export interface InvoicesViewProps {
  /**
   * Standalone module mode: pin a single ledger section (credit memos,
   * recurring, collections) and hide the invoice chrome/tab switcher so the
   * section opens as its own module page.
   */
  lockedTab?: SalesTab;
  title?: string;
  subtitle?: string;
}

export const InvoicesView: React.FC<InvoicesViewProps> = ({ lockedTab, title, subtitle }) => {
  const {
    companyProfile,
    tableDensity,
    openDocumentPreview,
    triggerShortcutNotice,
    setIsStatementOpen,
    setCurrentView,
    setNewInvoiceMode,
    setIsNewInvoiceOpen,
    activeFinancialYear,
    setActiveFinancialYearId,
  } = useAccounting();
  const { activeCompany, hasPermission, authenticated, permissions } = useAuth();
  const { width } = useResponsiveHeader();
  const isCompactCardLayout = width < 1200;
  const currency = companyProfile.currency || 'K';
  const canWrite = hasPermission('invoices:write');
  const { options: fxOptions, baseCurrency, rateFor: fxRateFor } = useFxRates();
  const {
    accounts: financialAccounts,
    loading: financialAccountsLoading,
    error: financialAccountsError,
    reload: reloadFinancialAccounts,
  } = useFinancialAccounts(undefined, { includeUndepositedFallback: true });

  const [activeTab, setActiveTab] = useState<SalesTab>(() => {
    if (lockedTab) return lockedTab;
    const pending = consumePendingViewTabTarget('invoices');
    const urlQuery = typeof window !== 'undefined' ? parseWorkspaceLocation(window.location)?.query : undefined;
    const reqTab = pending?.tab ?? urlQuery?.tab;
    if (reqTab === 'invoices' || reqTab === 'estimates') {
      return reqTab;
    }
    return 'invoices';
  });
  const [invoiceFilter, setInvoiceFilter] = useState<'all' | 'open' | 'paid' | 'receipts' | 'voided'>(() => {
    const pending = consumePendingViewTabTarget('invoices');
    const urlQuery = typeof window !== 'undefined' ? parseWorkspaceLocation(window.location)?.query : undefined;
    const reqFilter = pending?.filter ?? urlQuery?.filter;
    if (
      reqFilter === 'all' ||
      reqFilter === 'open' ||
      reqFilter === 'paid' ||
      reqFilter === 'receipts' ||
      reqFilter === 'voided'
    ) {
      return reqFilter;
    }
    return 'all';
  });

  useEffect(() => {
    const onTab = (e: Event) => {
      if (lockedTab) return;
      const detail = (e as CustomEvent<ViewTabTarget>).detail;
      if (!detail || detail.view !== 'invoices') return;
      if (detail.tab === 'invoices' || detail.tab === 'estimates') {
        setActiveTab(detail.tab);
      }
      if (
        detail.filter === 'all' ||
        detail.filter === 'open' ||
        detail.filter === 'paid' ||
        detail.filter === 'receipts' ||
        detail.filter === 'voided'
      ) {
        setInvoiceFilter(detail.filter);
      }
    };
    window.addEventListener(OPEN_VIEW_TAB_EVENT, onTab);
    return () => window.removeEventListener(OPEN_VIEW_TAB_EVENT, onTab);
  }, []);
  const [searchQuery, setSearchQuery] = useState('');
  const [creditMemoSearch, setCreditMemoSearch] = useState('');
  const [creditMemoSort, setCreditMemoSort] = useState<'date_desc' | 'date_asc' | 'total_desc' | 'total_asc'>('date_desc');
  const [recurringSearch, setRecurringSearch] = useState('');
  const [recurringSort, setRecurringSort] = useState<'nextdue_asc' | 'nextdue_desc' | 'customer_asc' | 'generated_desc'>('nextdue_asc');
  const [estimateSort, setEstimateSort] = useState<'date_desc' | 'date_asc' | 'total_desc' | 'total_asc' | 'number_asc'>('date_desc');
  const [sortField, setSortField] = useState<'invoiceNumber' | 'date' | 'total' | 'balanceDue'>('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  interface InvoicesViewCache {
    invoices: ApiInvoice[];
    payments: any[];
    creditMemos: any[];
    recurringList: any[];
    comms: { remindersSent: any[]; emailLog: any[]; reminderRules: any[] };
    customers: ApiCustomer[];
    inventoryItems: any[];
    accounts: ApiAccount[];
    aging: any;
  }

  const initialInvoicesCache = useMemo(
    () => getViewCache<InvoicesViewCache>('invoices:ledger', activeCompany?.id),
    [activeCompany?.id]
  );

  const [loading, setLoading] = useState(() => !initialInvoicesCache);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [pendingActionId, setPendingActionId] = useState<string | null>(null);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<number | null>(null);
  const [highlightedInvoiceId, setHighlightedInvoiceId] = useState<number | null>(null);
  const [highlightedPaymentId, setHighlightedPaymentId] = useState<number | null>(null);
  const [highlightedCreditMemoId, setHighlightedCreditMemoId] = useState<number | null>(null);
  const pendingOpenTargetRef = React.useRef<InvoiceOpenTarget | null>(null);
  const [detailInvoice, setDetailInvoice] = useState<ApiInvoice | null>(null);
  const [workspaceData, setWorkspaceData] = useState<any | null>(null);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const openingRef = React.useRef(false);
  const [selectedEstimateId, setSelectedEstimateId] = useState<number | null>(null);
  const [rowContextMenu, setRowContextMenu] = useState<{ x: number; y: number; type: 'invoice' | 'estimate'; record: any } | null>(null);

  const [invoices, setInvoices] = useState<ApiInvoice[]>(() => initialInvoicesCache?.invoices ?? []);
  const [payments, setPayments] = useState<any[]>(() => initialInvoicesCache?.payments ?? []);
  const [creditMemos, setCreditMemos] = useState<any[]>(() => initialInvoicesCache?.creditMemos ?? []);
  const [estimates, setEstimates] = useState<any[]>([]);
  const [costDetailsIncluded, setCostDetailsIncluded] = useState(true);
  const [recurringList, setRecurringList] = useState<any[]>(() => initialInvoicesCache?.recurringList ?? []);
  const [comms, setComms] = useState<{ remindersSent: any[]; emailLog: any[]; reminderRules: any[] }>(
    () =>
      initialInvoicesCache?.comms ?? {
        remindersSent: [],
        emailLog: [],
        reminderRules: [],
      }
  );
  const [logFilter, setLogFilter] = useState<'all' | 'queued' | 'sent' | 'failed'>('all');
  const [ruleForm, setRuleForm] = useState({ daysFromDue: '7', subject: 'Payment Reminder', body: 'Dear customer, this is a reminder that your invoice is outstanding. Thank you.', channel: 'whatsapp' });
  const [customers, setCustomers] = useState<ApiCustomer[]>(() => initialInvoicesCache?.customers ?? []);
  const [inventoryItems, setInventoryItems] = useState<any[]>(() => initialInvoicesCache?.inventoryItems ?? []);
  const [accounts, setAccounts] = useState<ApiAccount[]>(() => initialInvoicesCache?.accounts ?? []);
  const [aging, setAging] = useState<any>(() => initialInvoicesCache?.aging ?? null);

  /**
   * The A/R aging strip is derived from the sales-ledger load. It is only
   * rendered once real rows exist, so a failed load must say so (and offer a
   * retry) rather than leaving the user with no figure and no explanation.
   */
  const agingFigureState = resolveFinancialFigureState({
    loading,
    error: errorMsg,
    hasData: Boolean(aging?.totals),
  });

  const handleOpenPreview = async (kind: DocumentPreviewKind, id: number) => {
    try {
      const raw = await documentsApi.getDocumentPreview(kind, id);
      openDocumentPreview(mapApiPreviewToModel(raw, currency));
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load document preview');
    }
  };

  // Receipt Details Workspace
  const [receiptOpenId, setReceiptOpenId] = useState<number | null>(null);
  const [receiptWorkspace, setReceiptWorkspace] = useState<any | null>(null);
  const [receiptWorkspaceLoading, setReceiptWorkspaceLoading] = useState(false);
  const [receiptWorkspaceError, setReceiptWorkspaceError] = useState<string | null>(null);
  const receiptClickGuardRef = React.useRef<{ id: number; at: number } | null>(null);

  const openReceiptWorkspace = useCallback(async (paymentId: number, force = false) => {
    const now = Date.now();
    if (
      !force &&
      receiptClickGuardRef.current &&
      receiptClickGuardRef.current.id === paymentId &&
      now - receiptClickGuardRef.current.at < 450
    ) {
      return;
    }
    receiptClickGuardRef.current = { id: paymentId, at: now };
    setReceiptOpenId(paymentId);
    setReceiptWorkspaceLoading(true);
    setReceiptWorkspaceError(null);
    try {
      const ws = await commercialApi.getReceiptWorkspace(paymentId);
      setReceiptWorkspace(ws);
    } catch (err: any) {
      setReceiptWorkspaceError(err?.message || 'Failed to load payment receipt workspace');
    } finally {
      setReceiptWorkspaceLoading(false);
    }
  }, []);

  // Credit Note Details Workspace
  const [cmOpenId, setCmOpenId] = useState<number | null>(null);
  const [cmWorkspace, setCmWorkspace] = useState<any | null>(null);
  const [cmWorkspaceLoading, setCmWorkspaceLoading] = useState(false);
  const [cmWorkspaceError, setCmWorkspaceError] = useState<string | null>(null);
  const cmClickGuardRef = React.useRef<{ id: number; at: number } | null>(null);

  const openCreditMemoWorkspace = useCallback(async (creditMemoId: number, force = false) => {
    const now = Date.now();
    if (
      !force &&
      cmClickGuardRef.current &&
      cmClickGuardRef.current.id === creditMemoId &&
      now - cmClickGuardRef.current.at < 450
    ) {
      return;
    }
    cmClickGuardRef.current = { id: creditMemoId, at: now };
    setCmOpenId(creditMemoId);
    setCmWorkspaceLoading(true);
    setCmWorkspaceError(null);
    try {
      const ws = await commercialApi.getCreditMemoWorkspace(creditMemoId);
      setCmWorkspace(ws);
    } catch (err: any) {
      setCmWorkspaceError(err?.message || 'Failed to load credit note workspace');
    } finally {
      setCmWorkspaceLoading(false);
    }
  }, []);

  // Modals
  const [depositModalInvoice, setDepositModalInvoice] = useState<ApiInvoice | null>(null);
  const [writeOffModalInvoice, setWriteOffModalInvoice] = useState<ApiInvoice | null>(null);
  const [isDocModalOpen, setIsDocModalOpen] = useState(false);
  const [docMode, setDocMode] = useState<'invoice' | 'sales_receipt' | 'estimate'>('invoice');
  const [docNumber, setDocNumber] = useState('');
  const [docNumberLoading, setDocNumberLoading] = useState(false);
  const [docCustomerId, setDocCustomerId] = useState<number>(0);
  const [docDate, setDocDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [docTaxRate, setDocTaxRate] = useState('');
  const [docCurrency, setDocCurrency] = useState(baseCurrency);
  const [docExchangeRate, setDocExchangeRate] = useState('1');
  const [docDefaultsNotice, setDocDefaultsNotice] = useState<string | null>(null);
  const [docDiscountMode, setDocDiscountMode] = useState<'K' | '%'>('K');
  const [docDiscountValue, setDocDiscountValue] = useState('');
  const [docOtherCharges, setDocOtherCharges] = useState('');
  const [docPendingApprovalId, setDocPendingApprovalId] = useState<number | null>(null);
  const [docApprovalNotice, setDocApprovalNotice] = useState<string | null>(null);
  const docIdemRef = useRef<string>('');
  const [docDepositAcctId, setDocDepositAcctId] = useState<number>(0);
  const [docNotes, setDocNotes] = useState('');
  const [docLines, setDocLines] = useState<
    Array<{ itemId: string; description: string; quantity: string; rate: string; unitCost: string; taxable: boolean }>
  >([{ itemId: '', description: '', quantity: '1', rate: '0', unitCost: '0', taxable: true }]);

  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [pmtCustomerId, setPmtCustomerId] = useState<number>(0);
  const [pmtDate, setPmtDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [pmtMethod, setPmtMethod] = useState('ACH / Wire');
  const [pmtDepositAcctId, setPmtDepositAcctId] = useState<number>(0);
  const [pmtCurrency, setPmtCurrency] = useState(baseCurrency);
  const [pmtExchangeRate, setPmtExchangeRate] = useState('1');
  const [pmtRef, setPmtRef] = useState('');
  const [pmtAmount, setPmtAmount] = useState('');
  const [pmtAllocations, setPmtAllocations] = useState<Record<number, string>>({});

  const [isCreditMemoOpen, setIsCreditMemoOpen] = useState(false);
  const [cmCustomerId, setCmCustomerId] = useState<number>(0);
  const [cmDescription, setCmDescription] = useState('Print quality allowance / return');
  const [cmQuantity, setCmQuantity] = useState('1');
  const [cmRate, setCmRate] = useState('0');
  const [cmTaxRate, setCmTaxRate] = useState('');
  const [cmMemo, setCmMemo] = useState('');

  const [applyCmTarget, setApplyCmTarget] = useState<any | null>(null);
  const [applyCmInvoiceId, setApplyCmInvoiceId] = useState<number>(0);
  const [applyCmAmount, setApplyCmAmount] = useState('');

  const [isRecurringModalOpen, setIsRecurringModalOpen] = useState(false);
  const [recCustomerId, setRecCustomerId] = useState<number>(0);
  const [recFreq, setRecFreq] = useState<'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'annual'>('monthly');
  const [recStartDate, setRecStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [recDesc, setRecDesc] = useState('Monthly School Printing Retainer');
  const [recQty, setRecQty] = useState('1');
  const [recRate, setRecRate] = useState('2500');
  const [recTaxRate, setRecTaxRate] = useState('');
  const [editingRecurring, setEditingRecurring] = useState<any | null>(null);
  const [sendDoc, setSendDoc] = useState<SendDocumentPayload | null>(null);
  const [exportingExcel, setExportingExcel] = useState(false);

  const handleExportExcel = useCallback(async () => {
    setErrorMsg(null);
    setExportingExcel(true);
    try {
      await excelApi.exportEntity('invoices');
      triggerShortcutNotice('Exported invoices register to Excel (.xlsx).', 'success');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to export invoices to Excel.');
    } finally {
      setExportingExcel(false);
    }
  }, [triggerShortcutNotice]);

  // Invoice/credit-memo/recurring defaults come from the server
  // (GET /invoices/defaults): customer currency + FX snapshot, company tax
  // rate zeroed for exempt customers, payment terms. Never hard-coded.
  useEffect(() => {
    if (!isDocModalOpen || !docCustomerId) return;
    let cancelled = false;
    commercialApi
      .getInvoiceDefaults(docCustomerId)
      .then(d => {
        if (cancelled || !d) return;
        setDocTaxRate(String(d.taxRate ?? 0));
        if (d.currencyCode) setDocCurrency(String(d.currencyCode));
        setDocExchangeRate(String(d.exchangeRate ?? 1));
        setDocDefaultsNotice(
          d.fxMissing
            ? 'No FX rate found for this customer currency — enter the rate manually before saving.'
            : d.isTaxExempt
              ? `Customer is tax-exempt${d.taxExemptionReason ? ` (${d.taxExemptionReason})` : ''}; tax rate set to 0%.`
              : null
        );
      })
      .catch(() => {
        /* keep manually entered values */
      });
    return () => {
      cancelled = true;
    };
  }, [isDocModalOpen, docCustomerId]);

  useEffect(() => {
    if (!isCreditMemoOpen || !cmCustomerId) return;
    let cancelled = false;
    commercialApi
      .getInvoiceDefaults(cmCustomerId)
      .then(d => {
        if (!cancelled && d) setCmTaxRate(String(d.taxRate ?? 0));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isCreditMemoOpen, cmCustomerId]);

  useEffect(() => {
    if (!isRecurringModalOpen || !recCustomerId || editingRecurring) return;
    let cancelled = false;
    commercialApi
      .getInvoiceDefaults(recCustomerId)
      .then(d => {
        if (!cancelled && d) setRecTaxRate(String(d.taxRate ?? 0));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isRecurringModalOpen, recCustomerId, editingRecurring]);

  // Invoices are fetched through the paginated endpoint (bounded pages),
  // then the grid's client filters/sorts/paging apply as before.
  const fetchInvoicesViaPagination = useCallback(async (): Promise<ApiInvoice[]> => {
    const all: ApiInvoice[] = [];
    let page = 1;
    for (;;) {
      const res = await commercialApi.listInvoicesPaginated({ page, limit: 200 });
      all.push(...res.invoices);
      if (!res.pagination || !res.pagination.hasMore || page >= 50) break;
      page += 1;
    }
    return all;
  }, []);

  const loadData = useCallback(async () => {
    const cached = getViewCache<InvoicesViewCache>('invoices:ledger', activeCompany?.id);
    if (!cached) {
      setLoading(true);
    }
    setErrorMsg(null);
    try {
      const [invList, pmtList, cmList, recList, commResp, custList, invItems, acctList, arAging] = await Promise.all([
        fetchInvoicesViaPagination(),
        commercialApi.listPayments(),
        commercialApi.listCreditMemos(),
        commercialApi.listRecurringInvoices(),
        commercialApi.getCommunications(),
        commercialApi.listCustomers(),
        commercialApi.listInventory(),
        accountingApi.listAccounts(),
        commercialApi.getArAging(),
      ]);
      const nextComms = {
        remindersSent: commResp.remindersSent || [],
        emailLog: commResp.emailLog || [],
        reminderRules: commResp.reminderRules || [],
      };
      setInvoices(invList);
      setPayments(pmtList);
      setCreditMemos(cmList);
      setRecurringList(recList);
      setAging(arAging);
      setComms(nextComms);
      setCustomers(custList);
      setInventoryItems(invItems);
      setAccounts(acctList);
      setViewCache(
        'invoices:ledger',
        {
          invoices: invList,
          payments: pmtList,
          creditMemos: cmList,
          recurringList: recList,
          comms: nextComms,
          customers: custList,
          inventoryItems: invItems,
          accounts: acctList,
          aging: arAging,
        },
        activeCompany?.id
      );

      if (custList.length > 0 && !docCustomerId) {
        setDocCustomerId(custList[0].id);
        setPmtCustomerId(custList[0].id);
        setCmCustomerId(custList[0].id);
        setRecCustomerId(custList[0].id);
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to load sales ledger';
      setErrorMsg(msg);
      triggerShortcutNotice(msg, 'error', { actionLabel: 'Retry', onAction: () => { void loadData(); } });
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id, docCustomerId, fetchInvoicesViaPagination, triggerShortcutNotice]);

  const workspaceInvoiceIdRef = useRef<number | null>(null);
  useEffect(() => {
    workspaceInvoiceIdRef.current = workspaceData?.invoice?.id != null ? Number(workspaceData.invoice.id) : null;
  }, [workspaceData]);

  const refreshOpenWorkspace = useCallback(async (idOverride?: number) => {
    const targetId = idOverride ?? workspaceInvoiceIdRef.current;
    if (!targetId) return;
    try {
      const ws = await commercialApi.getInvoiceWorkspace(targetId, {
        includeCosts: true,
        includeProduction: true,
        includeAudit: true,
        includeDelivery: true,
      });
      // Only apply if the user hasn't closed or switched to another invoice meanwhile.
      if (workspaceInvoiceIdRef.current === targetId) {
        setWorkspaceData(ws);
      }
    } catch {
      // Keep existing workspace visible on transient background refresh error.
    }
  }, []);

  const openWorkspace = useCallback(async (id: number, opts?: { force?: boolean }) => {
    if (openingRef.current && !opts?.force) return;
    if (!opts?.force && workspaceData?.invoice?.id === id) return;
    openingRef.current = true;
    if (!opts?.force) setWorkspaceLoading(true);
    setErrorMsg(null);
    try {
      const ws = await commercialApi.getInvoiceWorkspace(id, {
        includeCosts: true,
        includeProduction: true,
        includeAudit: true,
        includeDelivery: true,
      });
      setWorkspaceData(ws);
      setSelectedInvoiceId(id);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load invoice workspace');
      if (!opts?.force) setWorkspaceData(null);
    } finally {
      if (!opts?.force) setWorkspaceLoading(false);
      openingRef.current = false;
    }
  }, [workspaceData]);

  const handleWorkspaceBack = useCallback(() => {
    workspaceInvoiceIdRef.current = null;
    setWorkspaceData(null);
  }, []);

  const sortInvoicesList = useCallback(
    (list: ApiInvoice[]) =>
      [...list].sort((a, b) => {
        const mult = sortDir === 'asc' ? 1 : -1;
        if (sortField === 'total') return (a.total - b.total) * mult;
        if (sortField === 'balanceDue') return (a.balanceDue - b.balanceDue) * mult;
        if (sortField === 'invoiceNumber') return a.invoiceNumber.localeCompare(b.invoiceNumber) * mult;
        return a.invoiceDate.localeCompare(b.invoiceDate) * mult;
      }),
    [sortDir, sortField]
  );

  const scrollRowIntoView = useCallback((recordSelector: string) => {
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        const row = document.querySelector<HTMLElement>(recordSelector);
        if (row && typeof row.scrollIntoView === 'function') {
          row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 60);
    });
  }, []);

  const applyOpenTarget = useCallback(
    (target: InvoiceOpenTarget | null): boolean => {
      if (!target) return false;
      // Locked standalone sections own their surface: ignore ledger deep-links,
      // except credit-memo row highlights on the standalone Credit Memos page.
      if (lockedTab) {
        if (
          lockedTab === 'creditMemos' &&
          (target.tab === 'creditMemos' || target.creditMemoId || target.creditNumber)
        ) {
          const cm = creditMemos.find(
            c =>
              (target.creditMemoId != null && c.id === target.creditMemoId) ||
              (target.creditNumber &&
                String(c.creditNumber).trim().toUpperCase() === String(target.creditNumber).trim().toUpperCase())
          );
          if (!cm) return false;
          setHighlightedCreditMemoId(cm.id);
          scrollRowIntoView(`[data-record-id="cm-${cm.id}"]`);
          return true;
        }
        return false;
      }

      // Payments / credit memos live in standalone modules now: hand the
      // pending target over to those views (they highlight on mount).
      if (target.tab === 'payments' || target.paymentId || target.paymentNumber) {
        setCurrentView('payments');
        return true;
      }
      if (target.tab === 'creditMemos' || target.creditMemoId || target.creditNumber) {
        setCurrentView('credit-memos');
        return true;
      }

      const inv = invoices.find(
        (i) =>
          (target.invoiceId != null && i.id === target.invoiceId) ||
          (target.invoiceNumber &&
            String(i.invoiceNumber).trim().toUpperCase() === String(target.invoiceNumber).trim().toUpperCase())
      );
      if (!inv) return false;

      if (target.mode === 'workspace') {
        setSelectedInvoiceId(inv.id);
        void openWorkspace(inv.id);
        return true;
      }

      setWorkspaceData(null);
      setActiveTab('invoices');
      setSearchQuery('');
      setInvoiceFilter('all');
      if (
        activeFinancialYear &&
        (inv.invoiceDate < activeFinancialYear.startDate || inv.invoiceDate > activeFinancialYear.endDate)
      ) {
        setActiveFinancialYearId('all');
      }
      const sorted = sortInvoicesList(invoices);
      const idx = sorted.findIndex((i) => i.id === inv.id);
      if (idx >= 0) {
        setPage(Math.floor(idx / pageSize) + 1);
      }
      setSelectedInvoiceId(inv.id);
      setHighlightedPaymentId(null);
      setHighlightedCreditMemoId(null);
      setHighlightedInvoiceId(inv.id);
      scrollRowIntoView(`[data-record-id="invoice-${inv.id}"]`);
      return true;
    },
    [
      activeFinancialYear,
      creditMemos,
      invoices,
      openWorkspace,
      pageSize,
      payments,
      scrollRowIntoView,
      setActiveFinancialYearId,
      sortInvoicesList,
      lockedTab,
    ]
  );

  // Cross-view record open (e.g. clicking an invoice number in Customer Statements).
  // Handles both already-mounted events and pending targets mounted after navigation.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<InvoiceOpenTarget>).detail;
      if (!detail) return;
      if (!applyOpenTarget(detail)) {
        pendingOpenTargetRef.current = detail;
      } else {
        pendingOpenTargetRef.current = null;
      }
    };
    window.addEventListener(OPEN_INVOICE_EVENT, onOpen);

    const pending = consumePendingInvoiceTarget() || pendingOpenTargetRef.current;
    if (pending) {
      if (applyOpenTarget(pending)) {
        pendingOpenTargetRef.current = null;
      } else {
        pendingOpenTargetRef.current = pending;
      }
    }
    return () => window.removeEventListener(OPEN_INVOICE_EVENT, onOpen);
  }, [applyOpenTarget]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    const handler = () => {
      void loadData();
      void refreshOpenWorkspace();
    };
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, handler);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, handler);
  }, [loadData, refreshOpenWorkspace]);

  useEffect(() => {
    if (!isDocModalOpen) return;
    let cancelled = false;
    setDocNumberLoading(true);
    const scope =
      docMode === 'estimate' ? 'estimate' : docMode === 'sales_receipt' ? 'sales_receipt' : 'invoice';
    commercialApi
      .getNextNumber(scope)
      .then((res) => {
        if (!cancelled) setDocNumber(res || '');
      })
      .catch(() => {
        if (!cancelled) setDocNumber('');
      })
      .finally(() => {
        if (!cancelled) setDocNumberLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isDocModalOpen, docMode]);

  const invoiceableItems = inventoryItems.filter(it => it.item_type !== 'raw_material');
  const bankAccounts = accounts.filter(a => (a.account_type === 'Bank' || a.account_type === 'OtherCurrentAsset') && a.is_active);

  const toggleSort = (field: typeof sortField) => {
    if (sortField === field) {
      setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('desc');
    }
  };

  const filteredInvoices = invoices
    .filter(inv => {
      if (activeFinancialYear) {
        if (inv.invoiceDate < activeFinancialYear.startDate || inv.invoiceDate > activeFinancialYear.endDate) {
          return false;
        }
      }
      const q = searchQuery.trim().toLowerCase();
      const party = resolveInvoicePartyDisplay(inv, customers);
      const matches =
        !q ||
        inv.invoiceNumber.toLowerCase().includes(q) ||
        inv.customerName.toLowerCase().includes(q) ||
        party.parentCustomer.toLowerCase().includes(q) ||
        (party.departmentBranch || '').toLowerCase().includes(q) ||
        (party.branchAccountCode || '').toLowerCase().includes(q) ||
        inv.notes.toLowerCase().includes(q);
      if (!matches) return false;
      if (invoiceFilter === 'open') return inv.status !== 'voided' && !inv.isSalesReceipt && inv.balanceDue > 0;
      if (invoiceFilter === 'paid') return inv.status !== 'voided' && (inv.balanceDue === 0 || inv.status === 'paid');
      if (invoiceFilter === 'receipts') return inv.isSalesReceipt && inv.status !== 'voided';
      if (invoiceFilter === 'voided') return inv.status === 'voided';
      return true;
    })
    .sort((a, b) => {
      const mult = sortDir === 'asc' ? 1 : -1;
      if (sortField === 'total') return (a.total - b.total) * mult;
      if (sortField === 'balanceDue') return (a.balanceDue - b.balanceDue) * mult;
      if (sortField === 'invoiceNumber') return a.invoiceNumber.localeCompare(b.invoiceNumber) * mult;
      return a.invoiceDate.localeCompare(b.invoiceDate) * mult;
    });

  const pagedInvoices = pageSlice(filteredInvoices, page, pageSize);

  const filteredCreditMemos = creditMemos
    .filter(cm => {
      const q = creditMemoSearch.trim().toLowerCase();
      if (!q) return true;
      return [cm.creditNumber, cm.customerName, cm.status].some(v => String(v || '').toLowerCase().includes(q));
    })
    .sort((a, b) => {
      if (creditMemoSort === 'date_asc') return String(a.creditDate || '').localeCompare(String(b.creditDate || ''));
      if (creditMemoSort === 'total_desc') return Number(b.total || 0) - Number(a.total || 0);
      if (creditMemoSort === 'total_asc') return Number(a.total || 0) - Number(b.total || 0);
      return String(b.creditDate || '').localeCompare(String(a.creditDate || ''));
    });

  const filteredRecurring = recurringList
    .filter(r => {
      const q = recurringSearch.trim().toLowerCase();
      if (!q) return true;
      return [r.customerName, r.frequency, r.nextDue].some(v => String(v || '').toLowerCase().includes(q));
    })
    .sort((a, b) => {
      if (recurringSort === 'nextdue_desc') return String(b.nextDue || '').localeCompare(String(a.nextDue || ''));
      if (recurringSort === 'customer_asc') return String(a.customerName || '').localeCompare(String(b.customerName || ''));
      if (recurringSort === 'generated_desc') return Number(b.generatedCount || 0) - Number(a.generatedCount || 0);
      return String(a.nextDue || '').localeCompare(String(b.nextDue || ''));
    });

  const filteredEstimates = estimates
    .filter(est => {
      const q = searchQuery.trim().toLowerCase();
      if (!q) return true;
      return [est.estimateNumber, est.customerName, est.status, est.expiryDate].some(v => String(v || '').toLowerCase().includes(q));
    })
    .sort((a, b) => {
      if (estimateSort === 'date_asc') return String(a.estimateDate || '').localeCompare(String(b.estimateDate || ''));
      if (estimateSort === 'total_desc') return Number(b.totalNum ?? b.total ?? 0) - Number(a.totalNum ?? a.total ?? 0);
      if (estimateSort === 'total_asc') return Number(a.totalNum ?? a.total ?? 0) - Number(b.totalNum ?? b.total ?? 0);
      if (estimateSort === 'number_asc') return String(a.estimateNumber || '').localeCompare(String(b.estimateNumber || ''));
      return String(b.estimateDate || '').localeCompare(String(a.estimateDate || ''));
    });

  // No tab switcher: Invoices & Receipts is the default (and only tabbed)
  // section here; Payments, Credit Memos, Recurring, and Reminders & Log
  // live in standalone modules (see PaymentsView / CreditMemosView / etc.).
  const salesTabs: Array<{
    id: SalesTab;
    label: string;
    icon: React.ReactNode;
    badge: number;
  }> = [];

  const openModalFor = (mode: 'invoice' | 'sales_receipt' | 'estimate') => {
    setDocMode(mode);
    setDocDepositAcctId(0);
    setDocLines([{ itemId: '', description: '', quantity: '1', rate: '0', unitCost: '0', taxable: true }]);
    setDocNotes('');
    setDocDefaultsNotice(null);
    setDocDiscountValue('');
    setDocDiscountMode('K');
    setDocOtherCharges('');
    setDocPendingApprovalId(null);
    setDocApprovalNotice(null);
    docIdemRef.current = newIdemKey();
    // Tax rate / currency / FX are populated from server defaults for the
    // selected customer by the effect above (not reset to base here).
    setIsDocModalOpen(true);
  };

  const handleSelectItemOnLine = (idx: number, itemIdStr: string) => {
    const it = invoiceableItems.find(x => String(x.id) === itemIdStr);
    setDocLines(prev =>
      prev.map((l, i) =>
        i !== idx
          ? l
          : {
              ...l,
              itemId: itemIdStr,
              description: it ? it.name : l.description,
              rate: it ? String(Number(it.sales_price || 0)) : l.rate,
              unitCost: it ? String(Number(it.unit_cost || 0)) : l.unitCost,
            }
      )
    );
  };

  const fallbackDocSummary = useMemo(() => {
    const gross = docLines.reduce(
      (sum, l) => sum + Math.max(0, Number(l.quantity) || 0) * Math.max(0, Number(l.rate) || 0),
      0
    );
    const taxableGross = docLines.reduce(
      (sum, l) =>
        sum + (l.taxable ? Math.max(0, Number(l.quantity) || 0) * Math.max(0, Number(l.rate) || 0) : 0),
      0
    );
    const rawDisc = Math.max(0, Number(docDiscountValue) || 0);
    const discountExceedsSubtotal = docDiscountMode === 'K' && rawDisc > gross && gross > 0;
    const discountAmt =
      rawDisc <= 0
        ? 0
        : Math.min(gross, docDiscountMode === '%' ? (gross * Math.min(100, rawDisc)) / 100 : rawDisc);
    const otherAmt = Math.max(0, Number(docOtherCharges) || 0);
    const net = Math.max(0, gross - discountAmt + otherAmt);
    const taxableNet = gross > 0 ? net * (taxableGross / gross) : 0;
    const rate = Math.max(0, Number(docTaxRate) || 0) / 100;
    const taxAmt = taxableNet * rate;
    const total = net + taxAmt;
    return { gross, rawDisc, discountAmt, discountExceedsSubtotal, otherAmt, taxAmt, total };
  }, [docLines, docDiscountMode, docDiscountValue, docOtherCharges, docTaxRate]);

  const handleSubmitDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!docCustomerId) return;
    if (docMode === 'sales_receipt' && !docDepositAcctId) {
      setErrorMsg('Select a Payment Method for the sales receipt.');
      return;
    }
    if (fallbackDocSummary.discountExceedsSubtotal) {
      setErrorMsg('Discount cannot exceed the document subtotal.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const payloadLines = docLines.map(l => ({
        itemId: l.itemId ? Number(l.itemId) : null,
        description: l.description.trim() || 'Printing Service / Product',
        quantity: l.quantity || '1',
        rate: l.rate || '0',
        unitCost: l.unitCost || '0',
        taxable: l.taxable,
      }));

      if (false) {
      } else {
        const inv = await commercialApi.createInvoice({
          customerId: docCustomerId,
          invoiceNumber: docNumber.trim() || undefined,
          invoiceDate: docDate,
          isSalesReceipt: docMode === 'sales_receipt',
          depositToAccountId: docMode === 'sales_receipt' ? docDepositAcctId : undefined,
          taxRate: docTaxRate.trim() === '' ? '0' : docTaxRate,
          ...(Number(docDiscountValue) > 0
            ? {
                discountType: docDiscountMode === '%' ? 'percent' : 'amount',
                discountValue: String(Math.max(0, Number(docDiscountValue) || 0)),
              }
            : {}),
          ...(Number(docOtherCharges) > 0 ? { otherCharges: String(Math.max(0, Number(docOtherCharges) || 0)) } : {}),
          currencyCode: docCurrency,
          exchangeRate: docCurrency === baseCurrency ? 1 : Number(docExchangeRate || 1),
          notes: docNotes || undefined,
          lines: payloadLines,
          idempotencyKey: docIdemRef.current || newIdemKey(),
          ...(docPendingApprovalId ? { approvalRequestId: docPendingApprovalId } : {}),
        });
        if ((inv as any).approvalRequired) {
          const reqId = Number((inv as any).approvalRequest?.id);
          if (Number.isInteger(reqId) && reqId > 0) setDocPendingApprovalId(reqId);
          setDocApprovalNotice(
            `Approval requested${Number.isInteger(reqId) && reqId > 0 ? ` (#${reqId})` : ''} — once approved, click Create again to post exactly this document (lines, discount and charges are kept).`
          );
          triggerShortcutNotice((inv as any).message || 'Invoice requires approval before posting.');
          return;
        }
        setDocPendingApprovalId(null);
        setDocApprovalNotice(null);
        triggerShortcutNotice(
          `${docMode === 'sales_receipt' ? 'Sales Receipt' : 'Invoice'} ${inv.invoiceNumber} posted to General Ledger`
        );
        setActiveTab('invoices');
      }
      setIsDocModalOpen(false);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Document creation failed');
    } finally {
      setBusy(false);
    }
  };

  const openReceivePaymentForInvoice = (inv?: ApiInvoice) => {
    const cid = inv ? inv.customerId : customers[0]?.id || 0;
    setPmtCustomerId(cid);
    setPmtDepositAcctId(0);
    setPmtCurrency(inv?.currencyCode || baseCurrency);
    setPmtExchangeRate(String(inv?.exchangeRate || 1));
    if (inv) {
      setPmtAmount(String(inv.foreignBalanceDue && inv.currencyCode !== baseCurrency ? inv.foreignBalanceDue : inv.balanceDue));
      setPmtAllocations({ [inv.id]: String(inv.balanceDue) });
    } else {
      setPmtAmount('');
      setPmtAllocations({});
    }
    setIsPaymentModalOpen(true);
  };

  const openInvoicesForPmtCust = invoices.filter(
    i => i.customerId === pmtCustomerId && i.status !== 'voided' && !i.isSalesReceipt && i.balanceDue > 0
  );

  const derivePaymentMethodLabel = (cat?: FinancialCategoryKey | null) => {
    if (cat === 'cash' || cat === 'undeposited') return 'Cash';
    if (cat === 'mobile_money') return 'Mobile Money';
    if (cat === 'credit_card') return 'Credit Card';
    return 'Bank Transfer';
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pmtDepositAcctId) {
      setErrorMsg('Select a Payment Method.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const allocs = Object.entries(pmtAllocations)
        .filter(([, amt]) => Number(amt) > 0)
        .map(([invoiceId, amount]) => ({ invoiceId: Number(invoiceId), amount }));
      const totalFromAllocs = allocs.reduce((s, a) => s + Number(a.amount), 0);
      const amountToSend = Number(pmtAmount) > 0 ? pmtAmount : String(totalFromAllocs);
      const selectedAcct = financialAccounts.find(a => a.id === String(pmtDepositAcctId));
      const derivedMethod = derivePaymentMethodLabel(selectedAcct?.category);

      const pmt = await commercialApi.recordPayment({
        customerId: pmtCustomerId,
        paymentDate: pmtDate,
        paymentMethod: derivedMethod,
        depositToAccountId: pmtDepositAcctId,
        referenceNumber: pmtRef || undefined,
        currencyCode: pmtCurrency,
        exchangeRate: pmtCurrency === baseCurrency ? 1 : Number(pmtExchangeRate || 1),
        amount: amountToSend,
        allocations: allocs,
        idempotencyKey: newIdemKey(),
      });
      if ((pmt as any).approvalRequired) {
        triggerShortcutNotice((pmt as any).message || 'Payment requires approval before posting.');
        setIsPaymentModalOpen(false);
        await loadData();
        return;
      }
      triggerShortcutNotice(`Recorded payment ${pmt.paymentNumber} & updated General Ledger`);
      setIsPaymentModalOpen(false);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Payment failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCreditMemo = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await commercialApi.createCreditMemo({
        customerId: cmCustomerId,
        taxRate: cmTaxRate || '0',
        memo: cmMemo || undefined,
        lines: [{ description: cmDescription, quantity: cmQuantity || '1', rate: cmRate || '0' }],
        idempotencyKey: newIdemKey(),
      });
      if ((res as any).approvalRequired) {
        triggerShortcutNotice((res as any).message || 'Credit memo requires approval before posting.');
        setIsCreditMemoOpen(false);
        await loadData();
        return;
      }
      triggerShortcutNotice(`Posted Credit Memo ${res.creditMemo?.creditNumber || ''}`);
      setIsCreditMemoOpen(false);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to create credit memo');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyCreditMemo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!applyCmTarget || !applyCmInvoiceId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await commercialApi.applyCreditMemo(applyCmTarget.id, {
        invoiceId: applyCmInvoiceId,
        amount: applyCmAmount,
      });
      triggerShortcutNotice(`Applied Credit Memo ${applyCmTarget.creditNumber} to invoice`);
      setApplyCmTarget(null);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to apply credit memo');
    } finally {
      setBusy(false);
    }
  };

  const handleVoidCreditMemo = async (cm: any) => {
    const reason = await appDialog.prompt({
      title: `Void Credit Memo ${cm.creditNumber}`,
      message: 'Voiding reverses the credit memo ledger impact. Provide an optional reason below.',
      label: 'Void reason (optional)',
      placeholder: 'Reason for voiding…',
      confirmLabel: 'Void Credit Memo',
      destructive: true,
      multiline: true,
    });
    if (reason === null) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await commercialApi.voidCreditMemo(cm.id, reason.trim() || undefined);
      triggerShortcutNotice(`Voided Credit Memo ${cm.creditNumber}`);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to void credit memo');
      triggerShortcutNotice(err?.message || 'Failed to void credit memo', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleReverseCreditApplication = async (application: { id: number; invoiceId: number; amount: string }) => {
    if (!cmOpenId) return;
    const reason = await appDialog.prompt({
      title: 'Reverse credit application',
      message: `Reverse the ${formatCurrency(Number(application.amount || 0), baseCurrency)} application from this credit note? The invoice balance and customer credit will be restored.`,
      label: 'Reversal reason (optional)',
      placeholder: 'Reason for reversal…',
      confirmLabel: 'Reverse Application',
      destructive: true,
      multiline: true,
    });
    if (reason === null) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await commercialApi.reverseCreditMemoApplication(cmOpenId, {
        applicationId: application.id,
        invoiceId: application.invoiceId,
        reason: reason.trim() || undefined,
      });
      triggerShortcutNotice('Credit application reversed');
      await loadData();
      await openCreditMemoWorkspace(cmOpenId, true);
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to reverse credit application', 'error');
    } finally {
      setBusy(false);
    }
  };

  const openEditRecurring = (r: any) => {
    const firstLine = Array.isArray(r.lines) && r.lines.length > 0 ? r.lines[0] : null;
    setEditingRecurring(r);
    setRecCustomerId(Number(r.customerId) || 0);
    setRecFreq(r.frequency || 'monthly');
    setRecStartDate(String(r.nextDue || '').slice(0, 10) || new Date().toISOString().slice(0, 10));
    setRecDesc(String(firstLine?.description || ''));
    setRecQty(firstLine ? String(firstLine.quantity ?? '1') : '1');
    setRecRate(firstLine ? String(firstLine.rate ?? '0') : '0');
    setRecTaxRate(r.taxRate != null ? String(r.taxRate) : '');
    setIsRecurringModalOpen(true);
  };

  const handleCreateRecurring = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      if (editingRecurring) {
        await commercialApi.updateRecurringInvoice(Number(editingRecurring.id), {
          version: editingRecurring.version,
          frequency: recFreq,
          nextDue: recStartDate,
          taxRate: recTaxRate.trim() === '' ? '0' : recTaxRate,
          lines: [{ description: recDesc, quantity: recQty || '1', rate: recRate || '0', taxable: true }],
        });
        triggerShortcutNotice('Recurring invoice schedule updated');
      } else {
        await commercialApi.createRecurringInvoice({
          customerId: recCustomerId,
          frequency: recFreq,
          startDate: recStartDate,
          taxRate: recTaxRate.trim() === '' ? '0' : recTaxRate,
          lines: [{ description: recDesc, quantity: recQty || '1', rate: recRate || '0', taxable: true }],
        });
        triggerShortcutNotice('Recurring invoice schedule saved');
      }
      setEditingRecurring(null);
      setIsRecurringModalOpen(false);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to save recurring invoice');
    } finally {
      setBusy(false);
    }
  };

  const handlePauseRecurring = async (r: any) => {
    const reason = await appDialog.prompt({
      title: `Pause schedule for ${r.customerName}`,
      message: 'Paused schedules generate no invoices until resumed. Provide an optional reason.',
      label: 'Pause reason (optional)',
      placeholder: 'Reason for pausing…',
      confirmLabel: 'Pause Schedule',
      destructive: true,
      multiline: true,
    });
    if (reason === null) return;
    setBusy(true);
    try {
      await commercialApi.pauseRecurringInvoice(Number(r.id), {
        version: r.version,
        reason: reason.trim() || undefined,
      });
      triggerShortcutNotice('Recurring schedule paused');
      await loadData();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to pause schedule', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleResumeRecurring = async (r: any) => {
    setBusy(true);
    try {
      await commercialApi.resumeRecurringInvoice(Number(r.id), { version: r.version });
      triggerShortcutNotice('Recurring schedule resumed');
      await loadData();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to resume schedule', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRecurring = async (r: any) => {
    const ok = await appDialog.confirm({
      title: 'Delete recurring schedule',
      message: `Delete the ${String(r.frequency || '').replace(/_/g, ' ')} schedule for ${r.customerName}? Past generated invoices are kept; the schedule will no longer run.`,
      confirmLabel: 'Delete Schedule',
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await commercialApi.deleteRecurringInvoice(Number(r.id));
      triggerShortcutNotice('Recurring schedule deleted');
      await loadData();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to delete schedule', 'error');
    } finally {
      setBusy(false);
    }
  };

  const getStatusBadge = (inv: ApiInvoice) => {
    if (inv.status === 'voided') {
      return (
        <StatusBadge tone="neutral" icon={<Ban className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
          Voided
        </StatusBadge>
      );
    }
    if ((inv as any).writeOffAmount && Number((inv as any).writeOffAmount) > 0) {
      return (
        <StatusBadge tone="neutral" icon={<Ban className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
          Written Off
        </StatusBadge>
      );
    }
    if ((inv as any).disputedAt) {
      return (
        <StatusBadge tone="warning" icon={<Clock className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
          Disputed
        </StatusBadge>
      );
    }
    if (inv.isSalesReceipt || inv.status === 'paid' || inv.balanceDue === 0) {
      return (
        <StatusBadge tone="success" icon={<CheckCircle2 className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
          {inv.isSalesReceipt ? 'Receipt' : 'Paid'}
        </StatusBadge>
      );
    }
    if (inv.status === 'partial') {
      return (
        <StatusBadge tone="purple" icon={<Clock className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
          Partial
        </StatusBadge>
      );
    }
    return (
      <StatusBadge tone="warning" icon={<Clock className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />}>
        Open
      </StatusBadge>
    );
  };
  const buildInvoiceActionContext = (inv: ApiInvoice, pendingId?: string | null): ActionEligibilityContext<ApiInvoice> => ({
    authenticated,
    permissions,
    role: activeCompany?.role || null,
    companyId: activeCompany?.id ?? null,
    moduleKey: 'invoices',
    entityType: inv.isSalesReceipt ? 'sales_receipt' : 'invoice',
    record: inv,
    recordStatus: inv.status,
    pendingActionIds: pendingId ? [pendingId] : [],
  });

  const buildInvoiceActionDefinitions = (inv: ApiInvoice): AdvancedActionDefinition<ApiInvoice>[] => {
    const canReceivePayment = !inv.isSalesReceipt && inv.status !== 'voided' && inv.balanceDue > 0;
    const canSendReminder = canReceivePayment;
    const canVoid = inv.status !== 'voided' && (inv.isSalesReceipt || inv.amountPaid === 0);
    const previewKind: DocumentPreviewKind = inv.isSalesReceipt ? 'sales_receipt' : 'invoice';
    return [
      {
        id: 'invoice.view',
        label: 'View & Print',
        icon: <Printer className="w-3.5 h-3.5 text-slate-600" />,
        group: 'view',
        groupLabel: 'Document',
        requiredPermission: 'invoices:read',
        execute: async () => { await handleOpenPreview(previewKind, inv.id); },
      },
      {
        id: 'invoice.receive-payment',
        label: 'Receive Payment',
        icon: <DollarSign className="w-3.5 h-3.5 text-emerald-600" />,
        group: 'process',
        groupLabel: 'Payments',
        requiredPermission: 'invoices:write',
        isVisible: () => canReceivePayment,
        isEnabled: () => canReceivePayment ? true : { enabled: false, reason: 'No open balance to receive' },
        execute: async () => { openReceivePaymentForInvoice(inv); },
      },
      {
        id: 'invoice.generate-delivery-note',
        label: 'Generate Delivery Note',
        icon: <Truck className="w-3.5 h-3.5 text-amber-600" />,
        group: 'process',
        groupLabel: 'Fulfillment',
        requiredPermission: 'delivery:write',
        isVisible: () => inv.status !== 'voided',
        isEnabled: () => inv.status !== 'voided' ? true : { enabled: false, reason: 'Cannot generate a delivery note for a voided invoice' },
        confirmation: {
          title: `Generate Delivery Note for ${inv.invoiceNumber}`,
          message: 'Create a prepared delivery note from this invoice? The delivery note will include the invoice lines and can be dispatched from Delivery Notes.',
          confirmLabel: 'Generate Delivery Note',
        },
        idempotency: 'recommended',
        execute: async () => {
          try {
            const res = await deliveryApi.createNoteFromInvoice({
              invoiceId: inv.id,
              dispatchDate: new Date().toISOString().slice(0, 10),
              idempotencyKey: `dn-from-invoice-${inv.id}-${Date.now()}`,
            });
            triggerShortcutNotice(`Delivery note ${res.deliveryNote?.deliveryNumber || ''} created for ${inv.invoiceNumber}`);
            await loadData();
            return { status: 'success' as const };
          } catch (err: any) {
            setErrorMsg(err?.message || 'Failed to generate delivery note');
            throw err;
          }
        },
      },
      {
        id: 'invoice.send-reminder',
        label: 'Send Payment Reminder',
        icon: <Mail className="w-3.5 h-3.5 text-blue-600" />,
        group: 'communication',
        groupLabel: 'Customer communication',
        requiredPermission: 'invoices:write',
        isVisible: () => canSendReminder,
        isEnabled: () => canSendReminder ? true : { enabled: false, reason: 'Invoice is not eligible for reminders' },
        execute: async () => {
          const cust = customers.find((c) => c.id === inv.customerId);
          setSendDoc({
            documentType: inv.isSalesReceipt ? 'Sales Receipt' : 'Invoice',
            documentNumber: inv.invoiceNumber,
            title: 'Payment Reminder',
            documentKind: inv.isSalesReceipt ? 'sales_receipt' : 'invoice',
            documentId: inv.id,
            customerId: inv.customerId,
            sourceModule: 'invoices_reminder',
            recipientName: cust?.companyName || inv.customerName || undefined,
            recipientEmail: cust?.email || undefined,
            recipientPhone: cust?.phone || undefined,
            amountLabel: formatCurrency(inv.total, currency),
            statusLabel: inv.status,
            dateLabel: inv.invoiceDate,
            summaryText: `Friendly payment reminder for ${inv.invoiceNumber}. Outstanding balance due: ${formatCurrency(inv.balanceDue, currency)} (Due ${inv.dueDate || 'on receipt'}).`,
            onCustomSend: async () => {
              await commercialApi.sendInvoiceReminder(inv.id).catch(() => {});
              await loadData();
            },
          });
        },
      },
      {
        id: 'invoice.void',
        label: 'Void Document (Reverse GL)',
        icon: <Ban className="w-3.5 h-3.5 text-rose-600" />,
        group: 'danger',
        groupLabel: 'Sensitive operations',
        destructive: true,
        risk: 'destructive',
        requiredPermission: 'invoices:write',
        isVisible: () => canVoid,
        isEnabled: () => canVoid ? true : { enabled: false, reason: 'Only unpaid, non-voided documents with no applied payments can be voided' },
        confirmation: {
          title: `Void ${inv.invoiceNumber}`,
          message: 'This will void the document and reverse its general ledger impact using the existing authorized workflow. Voiding cannot be used when applied payments/credits prevent it.',
          confirmLabel: 'Void Document',
          destructive: true,
          requireReason: false,
          reasonLabel: 'Reason (optional)',
          reasonPlaceholder: 'e.g. Posted in error',
          impactSummary: 'Financial impact: posts reversal entries and updates balances per backend rules.',
        },
        idempotency: 'recommended',
        execute: async (_ctx, helpers) => {
          try {
            await commercialApi.voidInvoice(inv.id, helpers.reason || 'Voided from Sales Ledger');
            triggerShortcutNotice(`Voided ${inv.invoiceNumber} & reversed GL entry`);
            await loadData();
            return { status: 'success' as const };
          } catch (err: any) {
            setErrorMsg(err?.message || 'Failed to void document');
            throw err;
          }
        },
      },
      {
        id: 'invoice.copy-number',
        label: 'Copy Document #',
        icon: <Copy className="w-3.5 h-3.5" />,
        group: 'admin',
        groupLabel: 'Other',
        requiredPermission: 'invoices:read',
        execute: async () => {
          await navigator.clipboard?.writeText(inv.invoiceNumber);
          triggerShortcutNotice(`Copied ${inv.invoiceNumber}`);
        },
      },
      {
        id: 'invoice.download-pdf',
        label: 'Download PDF',
        icon: <Printer className="w-3.5 h-3.5 text-slate-600" />,
        group: 'view',
        groupLabel: 'Document',
        requiredPermission: 'invoices:read',
        execute: async () => {
          try {
            const previewKind: DocumentPreviewKind = inv.isSalesReceipt ? 'sales_receipt' : 'invoice';
            const raw = await documentsApi.getDocumentPreview(previewKind, inv.id);
            const model = mapApiPreviewToModel(raw, currency);
            const mapped = mapPreviewModelToPrimeDoc(model);
            if (!mapped) {
              throw new Error('Unable to map document for PDF export');
            }

            const config = {
              ...(getStoredCompanyConfig() || {}),
              companyName: companyProfile.name,
              legalName: companyProfile.legalName,
              ein: companyProfile.ein,
              address: companyProfile.address,
              cityStateZip: companyProfile.cityStateZip,
              phone: companyProfile.phone,
              email: companyProfile.email,
            };

            await downloadPrimeDocumentLazy(
              mapped.type,
              mapped.data,
              config,
              `invoice-${inv.invoiceNumber}.pdf`
            );
            triggerShortcutNotice(`PDF downloaded for ${inv.invoiceNumber}`);
          } catch (err: any) {
            triggerShortcutNotice(`PDF download failed: ${err?.message || 'unknown error'}`, 'error');
          }
        },
      },
      {
        id: 'invoice.email',
        label: 'Email Invoice',
        icon: <Mail className="w-3.5 h-3.5 text-blue-600" />,
        group: 'communication',
        groupLabel: 'Customer communication',
        requiredPermission: 'invoices:write',
        isVisible: () => inv.status !== 'voided',
        execute: async () => {
          const cust = customers.find((c) => c.id === inv.customerId);
          setSendDoc({
            documentType: inv.isSalesReceipt ? 'Sales Receipt' : 'Invoice',
            documentNumber: inv.invoiceNumber,
            documentKind: inv.isSalesReceipt ? 'sales_receipt' : 'invoice',
            documentId: inv.id,
            customerId: inv.customerId,
            sourceModule: 'invoices_list_send',
            recipientName: cust?.companyName || inv.customerName || undefined,
            recipientEmail: cust?.email || undefined,
            recipientPhone: cust?.phone || undefined,
            amountLabel: formatCurrency(inv.total, currency),
            statusLabel: inv.status,
            dateLabel: inv.invoiceDate,
            summaryText: `Balance due: ${formatCurrency(inv.balanceDue, currency)} (Due ${inv.dueDate || '—'})`,
            onCustomSend: async () => {
              await commercialApi.sendInvoiceReminder(inv.id).catch(() => {});
              await loadData();
            },
          });
        },
      },
      {
        id: 'invoice.share',
        label: 'Share Invoice',
        icon: <Copy className="w-3.5 h-3.5 text-blue-600" />,
        group: 'communication',
        groupLabel: 'Customer communication',
        requiredPermission: 'invoices:read',
        execute: async () => {
          const cust = customers.find((c) => c.id === inv.customerId);
          setSendDoc({
            documentType: inv.isSalesReceipt ? 'Sales Receipt' : 'Invoice',
            documentNumber: inv.invoiceNumber,
            documentKind: inv.isSalesReceipt ? 'sales_receipt' : 'invoice',
            documentId: inv.id,
            customerId: inv.customerId,
            sourceModule: 'invoices_list_share',
            recipientName: cust?.companyName || inv.customerName || undefined,
            recipientEmail: cust?.email || undefined,
            recipientPhone: cust?.phone || undefined,
            amountLabel: formatCurrency(inv.total, currency),
            statusLabel: inv.status,
            dateLabel: inv.invoiceDate,
            summaryText: `Balance due: ${formatCurrency(inv.balanceDue, currency)} (Due ${inv.dueDate || '—'})`,
          });
        },
      },
      {
        id: 'invoice.receive-partial',
        label: 'Receive Partial Payment',
        icon: <DollarSign className="w-3.5 h-3.5 text-amber-600" />,
        group: 'process',
        groupLabel: 'Payments',
        requiredPermission: 'invoices:write',
        isVisible: () => canReceivePayment,
        isEnabled: () => (canReceivePayment ? true : { enabled: false, reason: 'No open balance to receive' }),
        execute: async () => { openReceivePaymentForInvoice(inv); },
      },
      {
        id: 'invoice.apply-deposit',
        label: 'Apply Customer Deposit',
        icon: <Wallet className="w-3.5 h-3.5 text-emerald-600" />,
        group: 'process',
        groupLabel: 'Payments & Prepayments',
        requiredPermission: 'invoices:write',
        isVisible: () => canReceivePayment,
        isEnabled: () => canReceivePayment ? true : { enabled: false, reason: 'No open balance to apply deposit' },
        execute: async () => { setDepositModalInvoice(inv); },
      },
      {
        id: 'invoice.toggle-dispute',
        label: inv.disputedAt ? 'Release Dispute / Hold' : 'Place on Dispute / Hold',
        icon: <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />,
        group: 'process',
        groupLabel: 'Disputes & Holds',
        requiredPermission: 'invoices:write',
        isVisible: () => inv.status !== 'voided' && inv.status !== 'draft',
        confirmation: inv.disputedAt
          ? {
              title: `Release hold on ${inv.invoiceNumber}`,
              message: 'This will release the dispute/hold from the invoice.',
              confirmLabel: 'Release Hold',
            }
          : {
              title: `Place ${inv.invoiceNumber} on hold`,
              message: 'This will flag the invoice as disputed/on hold. Provide a reason for the audit trail.',
              confirmLabel: 'Place Hold',
              requireReason: true,
              reasonLabel: 'Dispute reason',
              reasonPlaceholder: 'e.g. Customer queried paper quality / pricing',
            },
        execute: async (_ctx, helpers) => {
          try {
            await commercialApi.toggleInvoiceDispute(inv.id, helpers.reason, !inv.disputedAt);
            triggerShortcutNotice(`Updated dispute status for ${inv.invoiceNumber}`);
            await loadData();
          } catch (err: any) {
            setErrorMsg(err?.message || 'Failed to update dispute');
            throw err;
          }
        },
      },
      {
        id: 'invoice.write-off',
        label: 'Write-off Balance / Bad Debt',
        icon: <Scissors className="w-3.5 h-3.5 text-rose-600" />,
        group: 'danger',
        groupLabel: 'Adjustments & Write-offs',
        requiredPermission: 'invoices:writeoff',
        isVisible: () => canReceivePayment,
        isEnabled: () => canReceivePayment ? true : { enabled: false, reason: 'No open balance to write off' },
        execute: async () => { setWriteOffModalInvoice(inv); },
      },
      {
        id: 'invoice.payment-history',
        label: 'View Payment History',
        icon: <FileText className="w-3.5 h-3.5 text-slate-600" />,
        group: 'view',
        groupLabel: 'Payments',
        requiredPermission: 'invoices:read',
        execute: async () => {
          const related = payments.filter((p: any) => (p.allocations || []).some((a: any) => a.invoiceNumber === inv.invoiceNumber));
          if (related.length === 0) {
            triggerShortcutNotice(`No payments recorded for ${inv.invoiceNumber}`);
            return;
          }
          const summary = related.map((p: any) => `${p.paymentNumber}: ${formatCurrency(p.amount, currency)}`).join('\n');
          await appDialog.alert({
            title: `Payment History — ${inv.invoiceNumber}`,
            message: summary,
          });
        },
      },
      {
        id: 'invoice.customer-statement',
        label: 'View Customer Statement',
        icon: <FileText className="w-3.5 h-3.5 text-blue-600" />,
        group: 'view',
        groupLabel: 'Customer',
        requiredPermission: 'invoices:read',
        execute: async () => { setIsStatementOpen(true); },
      },
      {
        id: 'invoice.create-credit-note',
        label: 'Create Credit Note',
        icon: <FileText className="w-3.5 h-3.5 text-amber-600" />,
        group: 'process',
        groupLabel: 'Adjustments',
        requiredPermission: 'invoices:write',
        execute: async () => {
          setCmCustomerId(inv.customerId);
          setIsCreditMemoOpen(true);
        },
      },
      {
        id: 'invoice.process-refund',
        label: 'Process Refund',
        icon: <DollarSign className="w-3.5 h-3.5 text-rose-600" />,
        group: 'danger',
        groupLabel: 'Sensitive operations',
        destructive: true,
        requiredPermission: 'invoices:write',
        confirmation: { title: `Refund ${inv.invoiceNumber}`, message: 'Process a refund via credit note / payment reversal workflow.', confirmLabel: 'Proceed', destructive: true },
        execute: async () => {
          setCmCustomerId(inv.customerId);
          setIsCreditMemoOpen(true);
          triggerShortcutNotice('Opened credit memo for refund processing');
        },
      },
      {
        id: 'invoice.record-note',
        label: 'Record Internal Note',
        icon: <FileText className="w-3.5 h-3.5 text-slate-600" />,
        group: 'admin',
        groupLabel: 'Other',
        requiredPermission: 'invoices:write',
        execute: async () => {
          const note = await appDialog.prompt({
            title: `Internal Note — ${inv.invoiceNumber}`,
            message: 'Record an internal operational note on this invoice.',
            label: 'Internal note',
            placeholder: 'Enter note…',
            multiline: true,
          });
          if (note === null) return;
          const trimmed = note.trim();
          if (!trimmed) return;
          try {
            await commercialApi.updateInvoiceNotes(inv.id, trimmed);
            triggerShortcutNotice(`Recorded internal note on ${inv.invoiceNumber}`);
            await loadData();
          } catch (err: any) {
            setErrorMsg(err?.message || 'Failed to record note');
            throw err;
          }
        },
      },
      {
        id: 'invoice.audit-history',
        label: 'View Audit History',
        icon: <FileText className="w-3.5 h-3.5 text-slate-600" />,
        group: 'view',
        groupLabel: 'Audit',
        requiredPermission: 'audit:read',
        execute: async () => {
          try {
            const data = await requestJson<any>(`/api/audit/logs?limit=200`);
            const logs = (data.logs || []).filter((l: any) => l.tableName === 'invoices' && l.recordId === inv.id);
            if (logs.length === 0) {
              triggerShortcutNotice(`No audit entries for ${inv.invoiceNumber}`);
              return;
            }
            const summary = logs.map((l: any) => `${l.occurredAt} ${l.action} by ${l.actorUsername || 'system'}`).join('\n');
            await appDialog.alert({
              title: `Audit History — ${inv.invoiceNumber}`,
              message: summary,
            });
          } catch (err: any) {
            setErrorMsg(err?.message || 'Failed to load audit history');
          }
        },
      },
      {
        id: 'invoice.duplicate',
        label: 'Reorder / Duplicate Invoice',
        icon: <Copy className="w-3.5 h-3.5 text-blue-600" />,
        group: 'process',
        groupLabel: 'Document',
        requiredPermission: 'invoices:write',
        execute: async () => {
          try {
            let preview: Awaited<ReturnType<typeof commercialApi.getInvoiceReorderPreview>> | null = null;
            try {
              preview = await commercialApi.getInvoiceReorderPreview(inv.id);
            } catch {
              preview = null;
            }
            const changedLines = (preview?.lines || []).filter(l => l.changed);
            const message =
              preview && changedLines.length > 0
                ? [
                    `${changedLines.length} line item(s) have updated pricing compared to ${inv.invoiceNumber}:`,
                    ...changedLines.slice(0, 8).map(
                      l =>
                        `• ${l.description}: ${l.previousRate.toFixed(2)} → ${l.currentRate.toFixed(2)} (${l.deltaPct > 0 ? '+' : ''}${l.deltaPct}%${l.appliedRuleName ? ` · ${l.appliedRuleName}` : ''})`
                    ),
                    changedLines.length > 8 ? `…and ${changedLines.length - 8} more line(s).` : '',
                    `Subtotal: ${preview.previousSubtotal.toFixed(2)} → ${preview.currentSubtotal.toFixed(2)}.`,
                    `The original invoice (${inv.invoiceNumber}) keeps its historical prices unchanged.`,
                  ]
                    .filter(Boolean)
                    .join('\n')
                : `Create a new invoice copying all lines from ${inv.invoiceNumber} at current active prices. Historical invoice prices remain unchanged.`;

            const ok = await appDialog.confirm({
              title:
                preview && changedLines.length > 0
                  ? `Price Changes Detected — Reorder ${inv.invoiceNumber}`
                  : `Duplicate ${inv.invoiceNumber}`,
              message,
              confirmLabel: preview && changedLines.length > 0 ? 'Reorder with Current Prices' : 'Duplicate',
            });
            if (!ok) return;

            const lines = (preview?.lines?.length ? preview.lines : inv.lines || []).map((l: any) => ({
              itemId: l.itemId,
              variantId: l.variantId ?? null,
              variantName: l.variantName ?? null,
              description: l.description,
              quantity: String(l.quantity),
              rate: String(l.currentRate ?? l.rate),
              unitCost: String(l.unitCost ?? 0),
              taxable: l.taxable,
            }));
            const created = await commercialApi.createInvoice({
              customerId: inv.customerId,
              ...(inv.branchId ? { branchId: inv.branchId } : {}),
              invoiceDate: new Date().toISOString().slice(0, 10),
              isSalesReceipt: inv.isSalesReceipt,
              taxRate: String(inv.taxRate),
              ...(inv.discountType && Number(inv.discountValue) > 0
                ? { discountType: inv.discountType, discountValue: String(inv.discountValue) }
                : Number(inv.discountAmount) > 0
                ? { discountType: 'amount', discountValue: String(inv.discountAmount) }
                : {}),
              ...(Number(inv.otherCharges) > 0 ? { otherCharges: String(inv.otherCharges) } : {}),
              currencyCode: inv.currencyCode,
              exchangeRate: inv.exchangeRate,
              notes: inv.notes,
              lines: lines.length ? lines : [{ description: 'Duplicated invoice', quantity: '1', rate: '0', unitCost: '0', taxable: false }],
            });
            triggerShortcutNotice(`Reordered ${inv.invoiceNumber} -> ${created.invoiceNumber}`);
            await loadData();
          } catch (err: any) {
            setErrorMsg(err?.message || 'Failed to duplicate invoice');
            throw err;
          }
        },
      },
      {
        id: 'invoice.related-sales-order',
        label: 'View Related Sales Order',
        icon: <FileText className="w-3.5 h-3.5 text-slate-600" />,
        group: 'view',
        groupLabel: 'Related',
        requiredPermission: 'invoices:read',
        isVisible: () => false,
        execute: async () => {},
      },
      {
        id: 'invoice.related-job-order',
        label: 'View Related Job Order',
        icon: <FileText className="w-3.5 h-3.5 text-slate-600" />,
        group: 'view',
        groupLabel: 'Related',
        requiredPermission: 'invoices:read',
        execute: async () => { triggerShortcutNotice('Opening Examination module for related job orders'); },
      },
    ];
  };

  const buildEstimateActionContext = (est: any, pendingId?: string | null): ActionEligibilityContext<any> => ({
    authenticated,
    permissions,
    role: activeCompany?.role || null,
    companyId: activeCompany?.id ?? null,
    moduleKey: 'invoices',
    entityType: 'estimate',
    record: est,
    recordStatus: est.status,
    pendingActionIds: pendingId ? [pendingId] : [],
  });

  const buildEstimateActionDefinitions = (est: any): AdvancedActionDefinition<any>[] => {
    const canDecide = est.status === 'pending' || est.status === 'submitted' || est.status === 'draft';
    const isPending = est.status === 'pending';
    const canConvertToSO = est.status === 'accepted';
    const canConvertLegacy = est.status === 'accepted';
    return [
      {
        id: 'estimate.view',
        label: 'Preview & Print Estimate',
        icon: <Printer className="w-3.5 h-3.5 text-slate-600" />,
        group: 'view',
        groupLabel: 'Document',
        requiredPermission: 'estimates:read',
        execute: async () => { await handleOpenPreview('estimate', est.id); },
      },
      {
        id: 'estimate.approve',
        label: 'Approve Estimate',
        icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />,
        group: 'process',
        groupLabel: 'Estimate actions',
        requiredPermission: 'estimates:write',
        isVisible: () => canDecide,
        isEnabled: () => (isPending ? true : { enabled: false, reason: 'Only pending estimates can be approved' }),
        execute: async () => {
          try {
            await commercialApi.approveEstimate(est.id);
            triggerShortcutNotice(`Approved Estimate ${est.estimateNumber}`);
            await loadData();
          } catch (err: any) { setErrorMsg(err?.message); throw err; }
        },
      },
      {
        id: 'estimate.reject',
        label: 'Reject Estimate',
        icon: <X className="w-3.5 h-3.5 text-rose-600" />,
        group: 'danger',
        groupLabel: 'Sensitive operations',
        destructive: true,
        requiredPermission: 'estimates:write',
        isVisible: () => canDecide,
        isEnabled: () => (isPending ? true : { enabled: false, reason: 'Only pending estimates can be rejected' }),
        confirmation: {
          title: `Reject ${est.estimateNumber}`,
          message: 'Reject this estimate using the existing workflow.',
          confirmLabel: 'Reject Estimate',
          destructive: true,
        },
        execute: async (_ctx, helpers) => {
          try {
            await commercialApi.rejectEstimate(est.id, helpers.reason || 'Rejected from sales workspace');
            triggerShortcutNotice(`Rejected Estimate ${est.estimateNumber}`);
            await loadData();
          } catch (err: any) { setErrorMsg(err?.message); throw err; }
        },
      },
      {
        id: 'estimate.convert-so',
        label: est.status === 'converted_to_sales_order' ? 'Converted to Sales Order' : 'Convert to Sales Order',
        icon: <ArrowRight className="w-3.5 h-3.5 text-blue-600" />,
        group: 'process',
        groupLabel: 'Estimate actions',
        requiredPermission: 'estimates:write',
        isEnabled: () => (canConvertToSO ? true : { enabled: false, reason: est.status === 'converted_to_sales_order' ? 'Estimate already converted to Sales Order' : 'Only accepted estimates can be converted to Sales Orders' }),
        confirmation: {
          title: `Convert ${est.estimateNumber} to Sales Order`,
          message: 'Convert this accepted estimate into a Sales Order. No invoice or AR journal entry will be created at this stage.',
          confirmLabel: 'Convert to Sales Order',
        },
        idempotency: 'recommended',
        execute: async () => {
          try {
            const res = await requestJson<any>(`/api/estimates/${est.id}/convert-to-sales-order`, { method: 'POST', body: JSON.stringify({}) });
            triggerShortcutNotice(`Converted ${est.estimateNumber} -> ${res.salesOrder?.salesOrderNumber || 'Sales Order'}`);
            await loadData();
            return { status: 'success' as const };
          } catch (err: any) { setErrorMsg(err?.message); throw err; }
        },
      },
    ];
  };

  const renderInvoiceActions = (inv: ApiInvoice, triggerVariant: 'bordered' | 'ghost' = 'ghost') => {
    const defs = buildInvoiceActionDefinitions(inv);
    const ctx = buildInvoiceActionContext(inv, pendingActionId === `invoice:${inv.id}` ? pendingActionId : null);
    const resolved = resolveActions(defs, ctx);
    if (resolved.length === 0) return null;
    return (
      <TransactionActionMenu<ApiInvoice>
        label={`Actions for ${inv.invoiceNumber}`}
        actions={resolved}
        pendingActionId={pendingActionId}
        executionContext={buildInvoiceActionContext(inv, pendingActionId)}
        idempotencyRecordKey={inv.id}
        triggerVariant={triggerVariant}
        notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
        onExecuteAction={async (action) => {
          const actionKey = `invoice:${inv.id}:${action.definition.id}`;
          setPendingActionId(actionKey);
          try {
            const freshCtx = buildInvoiceActionContext(inv, null);
            const freshEval = resolveActions([action.definition], freshCtx)[0];
            if (!freshEval || !isActionExecutable(freshEval)) {
              throw new Error(freshEval?.evaluation?.reason || 'Action is no longer available');
            }
            const def = freshEval.definition;
            // confirmation handled by menu internal path only when execute is provided via internal flow;
            // we execute here with fresh check and rely on definition.execute side effects/confirmations encoded? 
            // our defs include confirmation metadata but execute directly; handle confirmation via prompt-like not needed except void handled in execute? 
            // AdvancedActionsMenu shows confirmation only when using internal executor without onExecuteAction. Since we supply onExecuteAction, we must honor confirmation ourselves.
            let reason: string | undefined;
            const confirmation = freshEval.evaluation.confirmation || (typeof def.confirmation === 'function' ? def.confirmation(freshCtx, def) : def.confirmation);
            if (confirmation) {
              const res = await confirmActionModal(confirmation);
              if (!res.confirmed) return;
              reason = res.reason;
            }
            if (typeof def.execute === 'function') {
              await def.execute(freshCtx, { notify: (m, t) => triggerShortcutNotice(m, t), reason });
            }
          } catch (err: any) {
            setErrorMsg(err?.message || 'Action failed');
            triggerShortcutNotice(err?.message || 'Action failed', 'error');
          } finally {
            setPendingActionId(null);
          }
        }}
      />
    );
  };

  const renderEstimateActions = (est: any, triggerVariant: 'bordered' | 'ghost' = 'ghost') => {
    const defs = buildEstimateActionDefinitions(est);
    const ctx = buildEstimateActionContext(est, pendingActionId === `estimate:${est.id}` ? pendingActionId : null);
    const resolved = resolveActions(defs, ctx);
    if (resolved.length === 0) return null;
    return (
      <AdvancedActionsMenu<any>
        label={`Actions for ${est.estimateNumber}`}
        actions={resolved}
        pendingActionId={pendingActionId}
        executionContext={buildEstimateActionContext(est, pendingActionId)}
        idempotencyRecordKey={est.id}
        triggerVariant={triggerVariant}
        notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
        onExecuteAction={async (action) => {
          const actionKey = `estimate:${est.id}:${action.definition.id}`;
          setPendingActionId(actionKey);
          try {
            const freshCtx = buildEstimateActionContext(est, null);
            const freshEval = resolveActions([action.definition], freshCtx)[0];
            if (!freshEval || !isActionExecutable(freshEval)) {
              throw new Error(freshEval?.evaluation?.reason || 'Action is no longer available');
            }
            const def = freshEval.definition;
            let reason: string | undefined;
            const confirmation = freshEval.evaluation.confirmation || (typeof def.confirmation === 'function' ? def.confirmation(freshCtx, def) : def.confirmation);
            if (confirmation) {
              const res = await confirmActionModal(confirmation);
              if (!res.confirmed) return;
              reason = res.reason;
            }
            if (typeof def.execute === 'function') {
              await def.execute(freshCtx, { notify: (m, t) => triggerShortcutNotice(m, t), reason });
            }
          } catch (err: any) {
            setErrorMsg(err?.message || 'Action failed');
            triggerShortcutNotice(err?.message || 'Action failed', 'error');
          } finally {
            setPendingActionId(null);
          }
        }}
      />
    );
  };

  if (workspaceLoading) {
    return (
      <PageShell>
        <div className="surface py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin text-brand-600" /> Loading invoice workspace...
        </div>
      </PageShell>
    );
  }

  // Search + status pills + period share one non-wrapping row. On the invoices
  // tab the row is part of the table card (InvoicesTable `toolbar` slot); other
  // tabs render it as the standalone strip above their section.
  const toolbarRow = (
    <>
      {salesTabs.length > 0 && (
        <Tabs
          tabs={salesTabs}
          value={activeTab}
          onChange={setActiveTab}
          ariaLabel="Sales ledger sections"
        />
      )}
      <div className="relative w-64 min-w-44">
        <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" strokeWidth={1.75} aria-hidden="true" />
        <input
          type="text"
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          placeholder="Search #, customer, memo..."
          className="app-input pl-9"
        />
      </div>
      {activeTab === 'invoices' && (
        <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 text-xs">
          {(['all', 'open', 'paid', 'receipts', 'voided'] as const).map(f => (
            <button
              key={f}
              type="button"
              onClick={() => setInvoiceFilter(f)}
              className={`px-3 py-1 rounded-md border text-2xs font-semibold capitalize whitespace-nowrap shrink-0 transition-colors ${
                invoiceFilter === f
                  ? 'bg-brand-600 text-white border-brand-600'
                  : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {f === 'receipts' ? 'Sales Receipts' : f}
            </button>
          ))}
          {activeFinancialYear && (
            <span className="ml-auto inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-2xs text-slate-500 dark:text-slate-400">
              <span>
                Period: <strong className="font-mono text-slate-700 dark:text-slate-200">{activeFinancialYear.code}</strong>
              </span>
              <button
                type="button"
                onClick={() => setActiveFinancialYearId('all')}
                className="text-brand-600 hover:underline dark:text-brand-400 font-semibold"
              >
                Show all years
              </button>
            </span>
          )}
        </div>
      )}
    </>
  );

  return (
    <PageShell>
      {workspaceData ? (
        <InvoiceDetailsWorkspace
          workspace={workspaceData}
          onBack={handleWorkspaceBack}
          onRefresh={() => {
            const invId = workspaceData.invoice?.id;
            if (invId) void openWorkspace(Number(invId), { force: true });
            void loadData();
          }}
          actionsSlot={
            (() => {
              const matchedInv = invoices.find((i) => i.id === workspaceData.invoice?.id);
              return matchedInv ? renderInvoiceActions(matchedInv) : undefined;
            })()
          }
          onCreateCreditNote={
            canWrite
              ? () => {
                  const custId = Number(workspaceData.invoice?.customerId ?? workspaceData.customer?.id ?? 0);
                  if (custId > 0) setCmCustomerId(custId);
                  setIsCreditMemoOpen(true);
                }
              : undefined
          }
        />
      ) : receiptOpenId != null ? (
        <ReceiptDetailsWorkspace
          workspace={receiptWorkspace}
          loading={receiptWorkspaceLoading}
          error={receiptWorkspaceError}
          onBack={() => {
            setReceiptOpenId(null);
            setReceiptWorkspace(null);
            setReceiptWorkspaceError(null);
          }}
          onRefresh={() => void openReceiptWorkspace(receiptOpenId, true)}
          onPrintPreview={(id) => void handleOpenPreview('payment_receipt', id)}
          onVoidReceipt={async (paymentId, receiptNumber) => {
            const ok = await confirmActionModal({
              title: `Void Receipt ${receiptNumber}?`,
              message:
                'This posts a compensating reversal journal entry and restores open balances on allocated invoices. The original receipt remains immutable for audit.',
              confirmLabel: 'Void Receipt',
              destructive: true,
            });
            if (!ok.confirmed) return;
            try {
              await commercialApi.voidPayment(paymentId);
              triggerShortcutNotice(`Reversed receipt ${receiptNumber}`);
              await loadData();
              await openReceiptWorkspace(paymentId, true);
            } catch (err: any) {
              triggerShortcutNotice(err?.message || 'Could not void payment receipt', 'error');
            }
          }}
        />
      ) : cmOpenId != null ? (
        <CreditNoteDetailsWorkspace
          workspace={cmWorkspace}
          loading={cmWorkspaceLoading}
          error={cmWorkspaceError}
          onBack={() => {
            setCmOpenId(null);
            setCmWorkspace(null);
            setCmWorkspaceError(null);
          }}
          onRefresh={() => void openCreditMemoWorkspace(cmOpenId, true)}
          onReverseApplication={(application) => void handleReverseCreditApplication(application)}
          onApplyCredit={(id) => {
            const cm = creditMemos.find((c) => c.id === id);
            if (!cm) return;
            const custOpen = invoices.filter(
              (i) => i.customerId === cm.customerId && i.status !== 'voided' && i.balanceDue > 0
            );
            setApplyCmTarget(cm);
            setApplyCmInvoiceId(custOpen[0]?.id || 0);
            setApplyCmAmount(String(Math.min(cm.remainingCredit, custOpen[0]?.balanceDue || cm.remainingCredit)));
          }}
        />
      ) : (
        <>
      <PageHeader
        title={title ?? 'Invoices & Accounts Receivable (A/R)'}
        subtitle={
          subtitle ??
          'Live A/R ledger for sales invoices, point-of-sale receipts, customer payments, credit memos, estimates, and recurring schedules.'
        }
        icon={<FileText className="h-4 w-4" strokeWidth={1.75} />}
        actions={lockedTab ? undefined : (
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={handleExportExcel}
              disabled={exportingExcel}
              icon={exportingExcel ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" strokeWidth={1.75} />}
            >
              Export Excel
            </Button>
            {canWrite && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setNewInvoiceMode('sales_receipt');
                    setIsNewInvoiceOpen(true);
                  }}
                  icon={<CreditCard className="h-3.5 w-3.5" strokeWidth={1.75} />}
                >
                  Sales Receipt
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setNewInvoiceMode('invoice');
                    setIsNewInvoiceOpen(true);
                  }}
                  icon={<Plus className="h-3.5 w-3.5" strokeWidth={1.75} />}
                >
                  New Invoice
                </Button>
              </>
            )}
          </>
        )}
      />

      {errorMsg && (
        <InlineAlert tone="error" onDismiss={() => setErrorMsg(null)}>
          {errorMsg}
        </InlineAlert>
      )}

      <FinancialDataNotice
        state={agingFigureState}
        label="sales ledger data"
        onRetry={loadData}
      />

      {/* Tabs + Search strip for tabs without an integrated table toolbar
          (hidden in locked standalone sections). On the invoices and estimates
          tabs this row is part of the table card (see `toolbarRow` uses). */}
      {!lockedTab && activeTab !== 'invoices' && activeTab !== 'estimates' && (
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-1 pb-3 dark:border-slate-800">
        {toolbarRow}
      </div>
      )}

      <ContentReveal
        loading={loading && invoices.length === 0 && payments.length === 0 && customers.length === 0}
        fallback={<LoadingState label="Loading commercial sales ledger..." rows={6} />}
        revealKey={activeTab}
      >
        <>
          {activeTab === 'invoices' && (
            <div>
              <InvoicesTable
                rows={pagedInvoices}
                colSpan={10}
                emptyMessage="No invoices or sales receipts match the current filter."
                selectedId={selectedInvoiceId}
                highlightedId={highlightedInvoiceId}
                resolveParty={(inv) => resolveInvoicePartyDisplay(inv, customers)}
                sortOptions={[
                  { value: 'date', label: 'Date', defaultDir: 'desc' },
                  { value: 'total', label: 'Total', defaultDir: 'desc' },
                  { value: 'balanceDue', label: 'Balance due', defaultDir: 'desc' },
                  { value: 'invoiceNumber', label: 'Invoice #', defaultDir: 'asc' },
                ]}
                sortKey={sortField}
                sortDir={sortDir}
                onSortChange={(key, dir) => {
                  setSortField(key as typeof sortField);
                  setSortDir(dir);
                }}
                sortLabel="Sort invoices"
                toolbar={
                  <div className="register-toolbar register-toolbar-nowrap justify-between gap-3">
                    {toolbarRow}
                  </div>
                }
                notify={(m, t) => triggerShortcutNotice(m, t)}
                onRowClick={(inv) => {
                  setHighlightedInvoiceId(null);
                  setSelectedInvoiceId(inv.id);
                  void openWorkspace(inv.id);
                }}
                onRowContextMenu={(inv, pt) => {
                  setSelectedInvoiceId(inv.id);
                  setRowContextMenu({ x: pt.x, y: pt.y, type: 'invoice', record: inv });
                }}
                renderHeader={() => (
                  <>
                    <th>
                      <button type="button" onClick={() => toggleSort('invoiceNumber')} className="inline-flex items-center gap-1">
                        <span>DOC #</span> <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th>CUSTOMER</th>
                    <th>DEPARTMENT</th>
                    <th>
                      <button type="button" onClick={() => toggleSort('date')} className="inline-flex items-center gap-1">
                        <span>DATE</span> <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="text-right">
                      <button type="button" onClick={() => toggleSort('total')} className="inline-flex items-center gap-1 ml-auto">
                        <span>TOTAL</span> <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="hidden min-[900px]:table-cell text-right">COST</th>
                    <th className="hidden min-[900px]:table-cell text-right">GROSS PROFIT</th>
                    <th className="text-right">BALANCE DUE</th>
                    <th className="text-center">STATUS</th>
                    <th className="text-right">ACTIONS</th>
                  </>
                )}
                renderMobileCard={(inv, selectionState) => {
                  const isHighlighted = highlightedInvoiceId === inv.id;
                  const party = resolveInvoicePartyDisplay(inv, customers);
                  const isVoided = inv.status === 'voided';
                  const isWriteOff = Boolean((inv as any).writeOffAmount && Number((inv as any).writeOffAmount) > 0);
                  const isDisputed = Boolean((inv as any).disputedAt);
                  const isSettled = isVoided || isWriteOff || inv.isSalesReceipt || inv.status === 'paid' || inv.balanceDue === 0;
                  const displayAmount = isSettled ? inv.total : (inv.balanceDue > 0 ? inv.balanceDue : inv.total);
                  const statusLabelText = isVoided
                    ? 'Voided'
                    : isWriteOff
                      ? 'Written Off'
                      : isDisputed
                        ? 'Disputed'
                        : inv.isSalesReceipt || inv.status === 'paid' || inv.balanceDue === 0
                          ? (inv.isSalesReceipt ? 'Receipt' : 'Paid')
                          : inv.status === 'partial'
                            ? 'Partial'
                            : 'Open';
                  const statusToneClass = isVoided || isWriteOff
                    ? 'font-medium text-slate-500 dark:text-slate-400'
                    : isDisputed
                      ? 'font-medium text-rose-600 dark:text-rose-400'
                      : isSettled
                        ? 'font-medium text-emerald-700 dark:text-emerald-400'
                        : inv.status === 'partial'
                          ? 'font-medium text-amber-700 dark:text-amber-400'
                          : 'font-medium text-brand-700 dark:text-brand-400';
                  const dueShort = formatShortCardDate(inv.dueDate);
                  const issuedShort = formatShortCardDate(inv.invoiceDate);
                  const dateLabel = isSettled
                    ? (issuedShort ? `Issued ${issuedShort}` : null)
                    : (dueShort ? `Due ${dueShort}` : issuedShort ? `Issued ${issuedShort}` : null);

                  const detailFields = [
                    { label: 'Document #', value: inv.invoiceNumber, mono: true },
                    ...(party.departmentBranch ? [{ label: 'Department', value: party.departmentBranch }] : []),
                    ...(issuedShort ? [{ label: 'Issued', value: issuedShort }] : []),
                    ...(dueShort ? [{ label: 'Due date', value: dueShort }] : []),
                    { label: 'Total', value: formatCurrency(inv.total, currency), mono: true },
                    { label: 'Balance due', value: formatCurrency(inv.balanceDue, currency), mono: true },
                    ...(costDetailsIncluded
                      ? [
                          { label: 'Cost', value: formatCurrency(inv.totalCost, currency), mono: true },
                          { label: 'Gross profit', value: formatCurrency(inv.grossProfit, currency), mono: true },
                        ]
                      : []),
                  ];

                  return (
                    <ResponsiveTableCard
                      key={inv.id}
                      row={inv}
                      rowKey={inv.id}
                      recordId={`invoice-${inv.id}`}
                      selected={selectionState.selected}
                      highlighted={isHighlighted}
                      muted={isVoided}
                      onToggleSelect={selectionState.onToggle}
                      selectLabel={`Select ${inv.invoiceNumber}`}
                      title={party.parentCustomer}
                      amount={formatCurrency(displayAmount, currency)}
                      amountClassName={
                        isVoided
                          ? 'text-slate-500 dark:text-slate-400'
                          : isSettled
                            ? 'text-slate-700 dark:text-slate-200'
                            : 'text-slate-900 dark:text-slate-50'
                      }
                      status={<span className={statusToneClass}>{statusLabelText}</span>}
                      meta={dateLabel}
                      details={{
                        title: party.parentCustomer,
                        subtitle: inv.invoiceNumber,
                        amount: formatCurrency(displayAmount, currency),
                        status: <span className={statusToneClass}>{statusLabelText}</span>,
                        fields: detailFields,
                        notes: inv.notes || undefined,
                        actions: renderInvoiceActions(inv, 'ghost'),
                        onOpenFull: () => {
                          setHighlightedInvoiceId(null);
                          setSelectedInvoiceId(inv.id);
                          void openWorkspace(inv.id);
                        },
                        openFullLabel: 'Open invoice',
                      }}
                      onOpenSheet={selectionState.onOpenSheet}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setSelectedInvoiceId(inv.id);
                        setRowContextMenu({ x: e.clientX, y: e.clientY, type: 'invoice', record: inv });
                      }}
                    />
                  );
                }}
                renderCells={(inv) => {
                  // Moderate row height: compact ~44px, comfortable ~48px (32px row-action button + cell padding).
                  // align-middle + nowrap/truncated cells below keep every row single-line.
                  const cellPad = tableDensity === 'compact' ? 'px-4 py-1.5 align-middle' : 'px-4 py-2 align-middle';
                  const party = resolveInvoicePartyDisplay(inv, customers);
                  return (
                    <>
                      <td className={`${cellPad} whitespace-nowrap`}>
                        <RecordNumberLink
                          number={inv.invoiceNumber}
                          title={`Open ${inv.invoiceNumber}`}
                          onClick={() => {
                            setHighlightedInvoiceId(null);
                            setSelectedInvoiceId(inv.id);
                            void openWorkspace(inv.id);
                          }}
                        />
                        {inv.currencyCode && inv.currencyCode !== baseCurrency && (
                          <span className="ml-1.5 text-2xs px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                            {inv.currencyCode}
                          </span>
                        )}
                      </td>
                      <td className={`${cellPad} font-sans font-semibold text-slate-900 dark:text-white`}>
                        <span className="block max-w-[280px] truncate" title={party.parentCustomer}>
                          {party.parentCustomer}
                        </span>
                      </td>
                      <td className={`${cellPad} font-sans`}>
                        {party.departmentBranch ? (
                          <div className="max-w-[220px] truncate font-medium text-slate-800 dark:text-slate-200" title={party.departmentBranch}>
                            {party.departmentBranch}
                          </div>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500">—</span>
                        )}
                      </td>
                      <td className={`${cellPad} text-slate-500 whitespace-nowrap`}>{inv.invoiceDate}</td>
                      <td className={`${cellPad} text-right font-bold tabular-nums whitespace-nowrap text-slate-900 dark:text-white`}>
                        {formatCurrency(inv.total, currency)}
                      </td>
                      <td className={`${cellPad} hidden min-[900px]:table-cell text-right text-slate-500 tabular-nums whitespace-nowrap`}>
                        {formatCurrency(inv.totalCost, currency)}
                      </td>
                      <td className={`${cellPad} hidden min-[900px]:table-cell text-right font-bold tabular-nums whitespace-nowrap`}>
                        <span className={inv.grossProfit >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                          {formatCurrency(inv.grossProfit, currency)}
                        </span>
                      </td>
                      <td className={`${cellPad} text-right font-bold text-brand-600 tabular-nums whitespace-nowrap dark:text-brand-400`}>
                        {formatCurrency(inv.balanceDue, currency)}
                      </td>
                      <td className={`${cellPad} text-center font-sans`}>{getStatusBadge(inv)}</td>
                      <td className={`${cellPad} text-right font-sans`}>{renderInvoiceActions(inv)}</td>
                    </>
                  );
                }}
                footer={
                  <Pagination
                    page={page}
                    pageSize={pageSize}
                    total={filteredInvoices.length}
                    onPageChange={setPage}
                    onPageSizeChange={size => {
                      setPageSize(size);
                      setPage(1);
                    }}
                    label="documents"
                  />
                }
              />
            </div>
          )}

          {activeTab === 'payments' && (
            <>
              <CustomerPaymentsTable
                payments={payments}
                currency={currency}
                authenticated={authenticated}
                permissions={permissions}
                role={activeCompany?.role || null}
                companyId={activeCompany?.id ?? null}
                canWrite={canWrite}
                highlightedId={highlightedPaymentId}
                headerAction={
                  canWrite ? (
                    <Button
                      variant="emerald"
                      size="sm"
                      onClick={() => openReceivePaymentForInvoice()}
                      icon={<Plus className="w-3.5 h-3.5" />}
                    >
                      Record Payment
                    </Button>
                  ) : undefined
                }
                onPreview={(id) => handleOpenPreview('payment_receipt', id)}
                onOpenWorkspace={(id) => void openReceiptWorkspace(id)}
                onOpenCustomer={() => setCurrentView('customers')}
                onOpenInvoiceNumber={({ invoiceId, invoiceNumber }) =>
                  openInvoiceRecord({ invoiceId, invoiceNumber, tab: 'invoices', mode: 'highlight' })
                }
                reload={loadData}
                notify={(m, t) => triggerShortcutNotice(m, t)}
              />
            </>
          )}

          {activeTab === 'creditMemos' && (
            <>
              <div className={`surface overflow-hidden ${isCompactCardLayout ? 'mb-3' : ''}`}>
                <div className="register-toolbar register-toolbar-nowrap justify-between gap-3">
                  <span className="section-title min-w-0 truncate whitespace-nowrap">Customer Credit Memos</span>
                  <div className="flex min-w-0 flex-nowrap items-center gap-2">
                    <div className="relative w-64 min-w-44">
                      <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" strokeWidth={1.75} aria-hidden="true" />
                      <input
                        type="text"
                        value={creditMemoSearch}
                        onChange={(e) => setCreditMemoSearch(e.target.value)}
                        placeholder="Search credit #, customer or status..."
                        aria-label="Search credit memos"
                        className="app-input pl-9"
                      />
                    </div>
                    <div className="w-44 min-w-28">
                      <select
                        aria-label="Sort credit memos"
                        value={creditMemoSort}
                        onChange={(e) => setCreditMemoSort(e.target.value as typeof creditMemoSort)}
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
                        className="shrink-0"
                        onClick={() => setIsCreditMemoOpen(true)}
                        icon={<Plus className="w-3.5 h-3.5" />}
                      >
                        Issue Credit Memo
                      </Button>
                    )}
                  </div>
                </div>
                {!isCompactCardLayout && (
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>CREDIT #</th>
                        <th>CUSTOMER</th>
                        <th className="hidden min-[900px]:table-cell">DATE</th>
                        <th className="text-right">TOTAL CREDIT</th>
                        <th className="text-right">REMAINING</th>
                        <th className="text-center">STATUS</th>
                        <th className="text-right">ACTIONS</th>
                      </tr>
                    </thead>
                    <tbody className="font-mono">
                      {filteredCreditMemos.length === 0 ? (
                        <tr><td colSpan={7} className="px-4 py-10 text-center text-slate-500 font-sans">{creditMemos.length === 0 ? 'No credit memos issued.' : 'No credit memos match your search.'}</td></tr>
                      ) : (
                        filteredCreditMemos.map(cm => {
                          const isHighlighted = highlightedCreditMemoId === cm.id;
                          return (
                          <tr
                            key={cm.id}
                            data-record-id={`cm-${cm.id}`}
                            data-highlighted={isHighlighted ? 'true' : undefined}
                            onClick={() => void openCreditMemoWorkspace(cm.id)}
                            className={`cursor-pointer ${isHighlighted ? 'bg-brand-50/95 dark:bg-brand-900/35 ring-2 ring-inset ring-brand-500/80 dark:ring-brand-400/80' : ''}`}
                          >
                            <td>
                              <RecordNumberLink
                                number={cm.creditNumber}
                                title={`Open ${cm.creditNumber} workspace`}
                                onClick={() => void openCreditMemoWorkspace(cm.id)}
                              />
                            </td>
                            <td className="font-sans font-semibold text-slate-900 dark:text-white">{cm.customerName}</td>
                            <td className="hidden min-[900px]:table-cell text-slate-500">{cm.creditDate}</td>
                            <td className="text-right font-bold tabular-nums">{formatCurrency(cm.total, currency)}</td>
                            <td className="text-right font-bold tabular-nums text-emerald-600 dark:text-emerald-400">{formatCurrency(cm.remainingCredit, currency)}</td>
                            <td className="text-center font-sans">
                              <StatusBadge tone={cm.status === 'voided' ? 'neutral' : cm.status === 'open' ? 'info' : 'success'}>
                                {cm.status}
                              </StatusBadge>
                            </td>
                            <td className="text-right font-sans" onClick={(e) => e.stopPropagation()}>
                              <div className="inline-flex items-center gap-1.5">
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => handleOpenPreview('credit_memo', cm.id)}
                                  icon={<Printer className="w-3 h-3" />}
                                >
                                  Preview
                                </Button>
                                {canWrite && cm.status === 'open' && cm.remainingCredit > 0 && (
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    onClick={() => {
                                      const custOpen = invoices.filter(i => i.customerId === cm.customerId && i.status !== 'voided' && i.balanceDue > 0);
                                      setApplyCmTarget(cm);
                                      setApplyCmInvoiceId(custOpen[0]?.id || 0);
                                      setApplyCmAmount(String(Math.min(cm.remainingCredit, custOpen[0]?.balanceDue || cm.remainingCredit)));
                                    }}
                                  >
                                    Apply to Invoice
                                  </Button>
                                )}
                                {canWrite && cm.status !== 'voided' && (
                                  <Button
                                    variant="danger"
                                    size="sm"
                                    onClick={() => void handleVoidCreditMemo(cm)}
                                    icon={<Ban className="w-3 h-3" />}
                                  >
                                    Void
                                  </Button>
                                )}
                              </div>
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
              {isCompactCardLayout && (
                filteredCreditMemos.length === 0 ? (
                  <div className="surface py-10 text-center text-xs text-slate-500">
                    {creditMemos.length === 0 ? 'No credit memos issued.' : 'No credit memos match your search.'}
                  </div>
                ) : (
                  <div className="compact-txn-list">
                    {filteredCreditMemos.map(cm => {
                      const isHighlighted = highlightedCreditMemoId === cm.id;
                      const cmTone = cm.status === 'voided' ? 'neutral' : cm.status === 'open' ? 'open' : 'paid';
                      return (
                        <CompactTransactionCard
                          key={cm.id}
                          recordId={`cm-${cm.id}`}
                          highlighted={isHighlighted}
                          muted={cm.status === 'voided'}
                          onClick={() => void openCreditMemoWorkspace(cm.id)}
                          primaryId={cm.creditNumber}
                          badge={
                            <CompactStatusPill tone={cmTone} className="capitalize">
                              {cm.status}
                            </CompactStatusPill>
                          }
                          amount={formatCurrency(cm.remainingCredit > 0 ? cm.remainingCredit : cm.total, currency)}
                          amountTone={cm.status === 'voided' ? 'paid' : cm.remainingCredit > 0 ? 'positive' : 'paid'}
                          subtitle={cm.customerName}
                          meta={
                            <>
                              <span>{formatCompactTxnDate(cm.creditDate)}</span>
                              <span aria-hidden="true">·</span>
                              <span>Total {formatCurrency(cm.total, currency)}</span>
                              <span aria-hidden="true">·</span>
                              <span>Rem {formatCurrency(cm.remainingCredit, currency)}</span>
                            </>
                          }
                          actions={
                            <div className="inline-flex items-center gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleOpenPreview('credit_memo', cm.id)}
                                icon={<Printer className="w-3.5 h-3.5" />}
                              >
                                Preview
                              </Button>
                              {canWrite && cm.status === 'open' && cm.remainingCredit > 0 && (
                                <Button
                                  variant="primary"
                                  size="sm"
                                  onClick={() => {
                                    const custOpen = invoices.filter(i => i.customerId === cm.customerId && i.status !== 'voided' && i.balanceDue > 0);
                                    setApplyCmTarget(cm);
                                    setApplyCmInvoiceId(custOpen[0]?.id || 0);
                                    setApplyCmAmount(String(Math.min(cm.remainingCredit, custOpen[0]?.balanceDue || cm.remainingCredit)));
                                  }}
                                >
                                  Apply
                                </Button>
                              )}
                              {canWrite && cm.status !== 'voided' && (
                                <Button
                                  variant="danger"
                                  size="sm"
                                  onClick={() => void handleVoidCreditMemo(cm)}
                                  icon={<Ban className="w-3 h-3" />}
                                >
                                  Void
                                </Button>
                              )}
                            </div>
                          }
                        />
                      );
                    })}
                  </div>
                )
              )}
            </>
          )}

          {activeTab === 'estimates' && (
            <div className="space-y-3">
              {!costDetailsIncluded && (
                <InlineAlert tone="warning">
                  <span className="inline-flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5" />
                    Production cost &amp; estimated margin columns are redacted for your current role permissions.
                  </span>
                </InlineAlert>
              )}
              <div className="surface overflow-hidden">
                <div className="register-toolbar register-toolbar-nowrap justify-between gap-3">
                  {toolbarRow}
                  <div className="w-36 min-w-28">
                    <select
                      aria-label="Sort estimates"
                      value={estimateSort}
                      onChange={(e) => setEstimateSort(e.target.value as typeof estimateSort)}
                      className="app-input"
                    >
                      <option value="date_desc">Date (Newest)</option>
                      <option value="date_asc">Date (Oldest)</option>
                      <option value="total_desc">Total (High–Low)</option>
                      <option value="total_asc">Total (Low–High)</option>
                      <option value="number_asc">Estimate # (A–Z)</option>
                    </select>
                  </div>
                </div>
                {!isCompactCardLayout && (
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>ESTIMATE #</th>
                        <th>CUSTOMER</th>
                        <th>DATE</th>
                        <th className="hidden min-[900px]:table-cell">EXPIRY</th>
                        <th className="text-right">TOTAL</th>
                        {costDetailsIncluded && <th className="hidden min-[900px]:table-cell text-right">EST. COST</th>}
                        {costDetailsIncluded && <th className="hidden min-[900px]:table-cell text-right">EST. PROFIT</th>}
                        <th className="text-center">STATUS</th>
                        <th className="text-right">ACTIONS</th>
                      </tr>
                    </thead>
                    <tbody className="font-mono">
                      {filteredEstimates.length === 0 ? (
                        <tr>
                          <td colSpan={costDetailsIncluded ? 9 : 7} className="px-4 py-10 text-center text-slate-500 font-sans">
                            {estimates.length === 0 ? 'No estimates or quotes created yet.' : 'No estimates match your search.'}
                          </td>
                        </tr>
                      ) : (
                        filteredEstimates.map(est => (
                          <tr
                            key={est.id}
                            onClick={() => setSelectedEstimateId(est.id)}
                            onContextMenu={(e) => { e.preventDefault(); setSelectedEstimateId(est.id); setRowContextMenu({ x: e.clientX, y: e.clientY, type: 'estimate', record: est }); }}
                            className={`cursor-pointer ${selectedEstimateId === est.id ? 'bg-blue-50/70 dark:bg-blue-900/20 ring-1 ring-inset ring-blue-200 dark:ring-blue-800' : ''}`}
                          >
                            <td>
                              <RecordNumberLink
                                number={est.estimateNumber}
                                title={`Preview ${est.estimateNumber}`}
                                onClick={() => handleOpenPreview('estimate', est.id)}
                              />
                            </td>
                            <td className="font-sans font-semibold text-slate-900 dark:text-white">{est.customerName}</td>
                            <td className="text-slate-500">{est.estimateDate}</td>
                            <td className="hidden min-[900px]:table-cell text-slate-500">{est.expiryDate}</td>
                            <td className="text-right font-bold tabular-nums">{formatCurrency(Number(est.totalNum ?? est.total), currency)}</td>
                            {costDetailsIncluded && (
                              <td className="hidden min-[900px]:table-cell text-right text-slate-500 tabular-nums">
                                {formatCurrency(Number(est.totalCostNum ?? est.totalCost ?? 0), currency)}
                              </td>
                            )}
                            {costDetailsIncluded && (
                              <td className="hidden min-[900px]:table-cell text-right font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                                {formatCurrency(Number(est.estimatedProfitNum ?? est.estimatedProfit ?? 0), currency)}
                              </td>
                            )}
                            <td className="text-center font-sans">
                              <StatusBadge tone={est.status === 'invoiced' || est.status === 'approved' ? 'success' : est.status === 'rejected' ? 'danger' : 'purple'}>
                                {est.status}
                              </StatusBadge>
                            </td>
                            <td className="text-right font-sans">
                              {renderEstimateActions(est)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                )}
              </div>
              {isCompactCardLayout && (
                filteredEstimates.length === 0 ? (
                  <div className="surface py-10 text-center text-xs text-slate-500">
                    {estimates.length === 0 ? 'No estimates or quotes created yet.' : 'No estimates match your search.'}
                  </div>
                ) : (
                  <div className="compact-txn-list">
                    {filteredEstimates.map(est => {
                      const estCost = Number(est.totalCostNum ?? est.totalCost ?? 0);
                      const estProfit = Number(est.estimatedProfitNum ?? est.estimatedProfit ?? 0);
                      const estTone =
                        est.status === 'invoiced' || est.status === 'approved'
                          ? 'paid'
                          : est.status === 'rejected'
                          ? 'danger'
                          : 'partial';
                      return (
                        <CompactTransactionCard
                          key={est.id}
                          recordId={`estimate-${est.id}`}
                          selected={selectedEstimateId === est.id}
                          onClick={() => setSelectedEstimateId(est.id)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setSelectedEstimateId(est.id);
                            setRowContextMenu({ x: e.clientX, y: e.clientY, type: 'estimate', record: est });
                          }}
                          primaryId={est.estimateNumber}
                          badge={
                            <CompactStatusPill tone={estTone} className="capitalize">
                              {est.status}
                            </CompactStatusPill>
                          }
                          amount={formatCurrency(Number(est.totalNum ?? est.total), currency)}
                          amountTone={est.status === 'invoiced' ? 'paid' : 'open'}
                          subtitle={est.customerName}
                          meta={
                            <>
                              <span>{formatCompactTxnDate(est.estimateDate)}</span>
                              {costDetailsIncluded && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>Cost {formatCurrency(estCost, currency)}</span>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-medium text-[#186b43] dark:text-emerald-400">
                                    +{formatCurrency(estProfit, currency)}
                                  </span>
                                </>
                              )}
                            </>
                          }
                          actions={renderEstimateActions(est, 'ghost')}
                        />
                      );
                    })}
                  </div>
                )
              )}
            </div>
          )}

          {activeTab === 'recurring' && (
            <>
              <div className={`surface overflow-hidden ${isCompactCardLayout ? 'mb-3' : ''}`}>
                <div className="register-toolbar register-toolbar-nowrap justify-between gap-3">
                  <span className="section-title flex min-w-0 items-center gap-1.5 whitespace-nowrap">
                    <Repeat className="w-4 h-4 text-brand-600 dark:text-brand-400" strokeWidth={1.75} />
                    <span>Recurring Invoice Schedules</span>
                  </span>
                  <div className="flex min-w-0 flex-wrap min-[900px]:flex-nowrap items-center gap-2">
                    <div className="relative w-64 min-w-44">
                      <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" strokeWidth={1.75} aria-hidden="true" />
                      <input
                        type="text"
                        value={recurringSearch}
                        onChange={(e) => setRecurringSearch(e.target.value)}
                        placeholder="Search customer, frequency or next due..."
                        aria-label="Search recurring schedules"
                        className="app-input pl-9"
                      />
                    </div>
                    <div className="w-44 min-w-28">
                      <select
                        aria-label="Sort recurring schedules"
                        value={recurringSort}
                        onChange={(e) => setRecurringSort(e.target.value as typeof recurringSort)}
                        className="app-input"
                      >
                        <option value="nextdue_asc">Next Due (Soonest)</option>
                        <option value="nextdue_desc">Next Due (Latest)</option>
                        <option value="customer_asc">Customer (A–Z)</option>
                        <option value="generated_desc">Generated (High–Low)</option>
                      </select>
                    </div>
                  {canWrite && (
                    <div className="flex flex-wrap shrink-0 items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={async () => {
                          try {
                            const res = await commercialApi.runDueRecurringInvoices();
                            triggerShortcutNotice(`Generated ${res.generatedCount} due recurring invoice(s)`);
                            await loadData();
                          } catch (err: any) {
                            setErrorMsg(err?.message);
                          }
                        }}
                        icon={<Play className="w-3.5 h-3.5" />}
                      >
                        Run Due Schedules Now
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => {
                          setEditingRecurring(null);
                          setIsRecurringModalOpen(true);
                        }}
                        icon={<Plus className="w-3.5 h-3.5" />}
                      >
                        New Schedule
                      </Button>
                    </div>
                  )}
                  </div>
                </div>
                {!isCompactCardLayout && (
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>CUSTOMER</th>
                        <th>FREQUENCY</th>
                        <th>NEXT DUE DATE</th>
                        <th className="hidden min-[900px]:table-cell">LAST GENERATED</th>
                        <th className="text-right">GENERATED</th>
                        <th>STATUS</th>
                        {canWrite && <th className="text-right">ACTIONS</th>}
                      </tr>
                    </thead>
                    <tbody className="font-mono">
                      {filteredRecurring.length === 0 ? (
                        <tr><td colSpan={canWrite ? 7 : 6} className="px-4 py-10 text-center text-slate-500 font-sans">{recurringList.length === 0 ? 'No recurring invoice schedules configured.' : 'No recurring schedules match your search.'}</td></tr>
                      ) : (
                        filteredRecurring.map(r => (
                          <tr key={r.id}>
                            <td className="font-sans font-semibold text-slate-900 dark:text-white">{r.customerName}</td>
                            <td className="capitalize">{r.frequency}</td>
                            <td className="text-brand-600 font-bold dark:text-brand-400">{r.nextDue}</td>
                            <td className="hidden min-[900px]:table-cell text-slate-500">{r.lastGeneratedDate || '—'}</td>
                            <td className="text-right tabular-nums">{r.generatedCount}</td>
                            <td className="font-sans">
                              <StatusBadge tone={r.isPaused ? 'warning' : r.isActive ? 'success' : 'neutral'}>
                                {r.isPaused ? 'Paused' : r.isActive ? 'Active' : 'Completed'}
                              </StatusBadge>
                              {r.lastRunStatus && r.lastRunStatus !== 'generated' && (
                                <div className="mt-0.5 text-2xs text-slate-500">Last run: {r.lastRunStatus}{r.lastRunError ? ` — ${r.lastRunError}` : ''}</div>
                              )}
                            </td>
                            {canWrite && (
                              <td className="font-sans">
                                <div className="flex flex-wrap items-center justify-end gap-1.5">
                                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => openEditRecurring(r)}>Edit</Button>
                                  {r.isPaused ? (
                                    <Button size="sm" variant="primary" disabled={busy} onClick={() => void handleResumeRecurring(r)}>Resume</Button>
                                  ) : (
                                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => void handlePauseRecurring(r)}>Pause</Button>
                                  )}
                                  <Button size="sm" variant="danger" disabled={busy} onClick={() => void handleDeleteRecurring(r)}>Delete</Button>
                                </div>
                              </td>
                            )}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                )}
              </div>
              {isCompactCardLayout && (
                filteredRecurring.length === 0 ? (
                  <div className="surface py-10 text-center text-xs text-slate-500">
                    {recurringList.length === 0 ? 'No recurring invoice schedules configured.' : 'No recurring schedules match your search.'}
                  </div>
                ) : (
                  <div className="compact-txn-list">
                    {filteredRecurring.map(r => (
                      <CompactTransactionCard
                        key={r.id}
                        recordId={`recurring-${r.id}`}
                        primaryId={r.customerName}
                        badge={
                          <CompactStatusPill tone={r.isPaused ? 'partial' : r.isActive ? 'paid' : 'neutral'}>
                            {r.isPaused ? 'Paused' : r.isActive ? 'Active' : 'Completed'}
                          </CompactStatusPill>
                        }
                        amount={`${r.generatedCount} runs`}
                        amountTone={r.isPaused ? 'paid' : r.isActive ? 'open' : 'paid'}
                        subtitle={<span className="capitalize">{r.frequency} schedule</span>}
                        meta={
                          <>
                            <span>Next {formatCompactTxnDate(r.nextDue)}</span>
                            <span aria-hidden="true">·</span>
                            <span>Last {r.lastGeneratedDate ? formatCompactTxnDate(r.lastGeneratedDate) : '—'}</span>
                          </>
                        }
                        actions={
                          canWrite ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button size="sm" variant="secondary" disabled={busy} onClick={() => openEditRecurring(r)}>Edit</Button>
                              {r.isPaused ? (
                                <Button size="sm" variant="primary" disabled={busy} onClick={() => void handleResumeRecurring(r)}>Resume</Button>
                              ) : (
                                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void handlePauseRecurring(r)}>Pause</Button>
                              )}
                              <Button size="sm" variant="danger" disabled={busy} onClick={() => void handleDeleteRecurring(r)}>Delete</Button>
                            </div>
                          ) : undefined
                        }
                      />
                    ))}
                  </div>
                )
              )}
            </>
          )}

          {activeTab === 'collections' && (
            <>
              <div className="surface p-4">
                <div className="section-title mb-2">Reminder Rules</div>
                <div className="grid grid-cols-1 gap-2 min-[600px]:grid-cols-2 min-[900px]:grid-cols-4">
                  <input type="number" value={ruleForm.daysFromDue} onChange={e => setRuleForm(f => ({ ...f, daysFromDue: e.target.value }))} className="app-input" aria-label="Days from due" />
                  <select value={ruleForm.channel} onChange={e => setRuleForm(f => ({ ...f, channel: e.target.value }))} className="app-input" aria-label="Channel">
                    <option value="whatsapp">WhatsApp</option>
                    <option value="email">Email</option>
                  </select>
                  <input type="text" value={ruleForm.subject} onChange={e => setRuleForm(f => ({ ...f, subject: e.target.value }))} className="app-input" aria-label="Subject" />
                  <input type="text" value={ruleForm.body} onChange={e => setRuleForm(f => ({ ...f, body: e.target.value }))} className="app-input min-[600px]:col-span-2" aria-label="Body" />
                </div>
                <div className="mt-2 flex justify-end">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={async () => {
                      try {
                        await commercialApi.createReminderRule({ daysFromDue: Number(ruleForm.daysFromDue), subject: ruleForm.subject, body: ruleForm.body, enabled: true, channel: ruleForm.channel });
                        triggerShortcutNotice('Reminder rule added');
                        await loadData();
                      } catch (e: any) {
                        triggerShortcutNotice(e?.message || 'Failed to add rule', 'error');
                      }
                    }}
                  >
                    Add Rule
                  </button>
                </div>
                <div className="mt-2 divide-y divide-slate-100 dark:divide-white/5">
                  {comms.reminderRules.length === 0 && <div className="py-2 text-2xs text-slate-500">No reminder rules yet.</div>}
                  {comms.reminderRules.map((r: any) => (
                    <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-2xs">
                      <span className="font-semibold text-slate-700 dark:text-slate-200">{r.daysFromDue}d · {r.subject} · {r.channel || 'whatsapp'}</span>
                      <button
                        type="button"
                        className="text-rose-500 hover:underline"
                        onClick={async () => {
                          try {
                            await commercialApi.deleteReminderRule(r.id);
                            triggerShortcutNotice('Rule deleted');
                            await loadData();
                          } catch (e: any) {
                            triggerShortcutNotice(e?.message || 'Delete failed', 'error');
                          }
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-1 min-[900px]:grid-cols-2 gap-6">
                <div className="surface overflow-hidden">
                <div className="surface-header flex flex-wrap items-center justify-between gap-2">
                  <span className="section-title">Collections &amp; Payment Reminders Dispatched</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm shrink-0"
                    onClick={async () => {
                      try {
                        const r = await commercialApi.processDueReminders();
                        triggerShortcutNotice(`Due reminders: ${r.sent} sent, ${r.skipped} skipped`);
                        await loadData();
                      } catch (e: any) {
                        triggerShortcutNotice(e?.message || 'Failed to run due reminders', 'error');
                      }
                    }}
                  >
                    Run due reminders
                  </button>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {comms.remindersSent.length === 0 ? (
                    <div className="p-6 text-center text-slate-500 dark:text-slate-400">No invoice reminders sent yet. Use Row Actions on any Open Invoice.</div>
                  ) : (
                    comms.remindersSent.map(rem => (
                      <div key={rem.id} className="p-3.5 flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5 flex-wrap">
                            <RecordNumberLink
                              number={rem.invoiceNumber}
                              onClick={() =>
                                openInvoiceRecord({
                                  invoiceId: rem.invoiceId,
                                  invoiceNumber: rem.invoiceNumber,
                                  tab: 'invoices',
                                  mode: 'highlight',
                                })
                              }
                            />
                            <span>· {rem.customerName}</span>
                          </div>
                          <div className="text-2xs text-slate-500">To: {rem.recipient} · Sent {new Date(rem.sentAt).toLocaleString()}</div>
                        </div>
                        <div className="text-right font-mono">
                          <div className="font-bold text-brand-600 dark:text-brand-400 tabular-nums">{formatCurrency(rem.balanceDue, currency)}</div>
                          <span className="text-2xs uppercase text-emerald-600 dark:text-emerald-400 font-bold">{rem.status}</span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="surface overflow-hidden">
                <div className="surface-header flex flex-wrap items-center justify-between gap-2">
                  <span className="section-title">Outbound Communications Audit Log</span>
                  <div className="w-36 min-w-28">
                    <select
                      value={logFilter}
                      onChange={e => setLogFilter(e.target.value as any)}
                      className="app-input text-2xs"
                      aria-label="Filter communications by status"
                    >
                      <option value="all">All statuses</option>
                      <option value="queued">Queued</option>
                      <option value="sent">Sent</option>
                      <option value="failed">Failed</option>
                    </select>
                  </div>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {comms.emailLog.length === 0 ? (
                    <div className="p-6 text-center text-slate-500 dark:text-slate-400">No communications logged yet.</div>
                  ) : (
                    comms.emailLog
                      .filter(em => (logFilter === 'all' ? true : em.status === logFilter))
                      .map(em => (
                      <div key={em.id} className="p-3.5 flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-slate-900 dark:text-white">{em.subject}</div>
                          <div className="text-2xs text-slate-500">
                            {em.recipient} · {new Date(em.sentAt).toLocaleString()}
                            {Number(em.attempts || 0) > 0 ? ` · ${em.attempts} attempt(s)` : ''}
                          </div>
                          {em.lastError && (
                            <div className="text-2xs text-rose-600 dark:text-rose-400">{em.lastError}</div>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                        <StatusBadge
                          tone={
                            em.status === 'sent'
                              ? 'success'
                              : em.status === 'failed'
                              ? 'danger'
                              : em.status === 'skipped'
                              ? 'warning'
                              : 'neutral'
                          }
                        >
                          {em.status}
                        </StatusBadge>
                        {(em.status === 'failed' || em.status === 'sent') && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              const matchedCust = customers.find(
                                (c) =>
                                  (em.customerId && c.id === em.customerId) ||
                                  (em.recipient &&
                                    (c.email?.toLowerCase() === String(em.recipient).toLowerCase() ||
                                      c.phone === em.recipient))
                              );
                              const entityKind = em.entityType ? String(em.entityType).toLowerCase() : undefined;
                              const supportedKind =
                                entityKind && ['invoice', 'sales_receipt', 'estimate', 'quote', 'credit_memo', 'payment_receipt', 'customer_statement'].includes(entityKind)
                                  ? entityKind
                                  : undefined;
                              setSendDoc({
                                documentType: em.subject || 'Communication',
                                documentNumber: em.entityId ? `#${em.entityId}` : String(em.id),
                                documentKind: supportedKind,
                                documentId: supportedKind && em.entityId ? Number(em.entityId) : undefined,
                                customerId: matchedCust?.id || em.customerId || undefined,
                                sourceModule: 'collections_resend',
                                recipientName: matchedCust?.companyName || undefined,
                                recipientEmail: matchedCust?.email || (String(em.recipient || '').includes('@') ? em.recipient : undefined),
                                recipientPhone: matchedCust?.phone || (!String(em.recipient || '').includes('@') ? em.recipient : undefined),
                                summaryText: em.subject || undefined,
                                onCustomSend: async () => {
                                  await commercialApi.resendEmail(em.id).catch(() => {});
                                  await loadData();
                                },
                              });
                            }}
                          >
                            Resend
                          </button>
                        )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
              </div>
            </>
          )}
        </>
      </ContentReveal>
        </>
      )}

      <ModalShell open={isDocModalOpen} onClose={() => setIsDocModalOpen(false)} size="3xl" titleId="ar-doc-modal-title">
        <ModalHeader
          titleId="ar-doc-modal-title"
          title={docMode === 'estimate' ? 'New Customer Estimate / Quote' : docMode === 'sales_receipt' ? 'New Point-of-Sale Receipt' : 'New Customer Invoice'}
          icon={<FileText className="h-4 w-4" />}
          tone="brand"
          onClose={() => setIsDocModalOpen(false)}
        />
        <form id="ar-doc-form" onSubmit={handleSubmitDoc} className="flex min-h-0 flex-1 flex-col">
          <ModalBody>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <FormField label={docMode === 'estimate' ? 'Quote / Estimate #' : docMode === 'sales_receipt' ? 'Receipt #' : 'Invoice Number'}>
                <input
                  id="ar-doc-number"
                  type="text"
                  readOnly
                  value={docNumber}
                  placeholder={docNumberLoading ? 'Generating...' : 'Auto-generated'}
                  className="app-input app-input-mono font-bold text-brand-700 dark:text-brand-300 bg-slate-50 dark:bg-slate-800/70"
                />
                <p className="mt-1 text-2xs font-mono text-brand-700 dark:text-brand-300">
                  {docNumberLoading
                    ? 'Generating number...'
                    : `Auto-generated number: ${docNumber || 'Pending'}`}
                </p>
              </FormField>
              <FormField label="Customer" required>
                <select
                  value={docCustomerId}
                  onChange={e => setDocCustomerId(Number(e.target.value))}
                  className="app-input"
                  required
                >
                  {customers.map(c => (
                    <option key={c.id} value={c.id}>{c.companyName}</option>
                  ))}
                </select>
              </FormField>
              <FormField label="Date" required>
                <input type="date" value={docDate} onChange={e => setDocDate(e.target.value)} className="app-input app-input-mono" required />
              </FormField>
              <FormField label="Tax Rate (%)">
                <input type="number" step="0.01" value={docTaxRate} onChange={e => setDocTaxRate(e.target.value)} className="app-input app-input-mono" />
                {docDefaultsNotice && <p className="mt-1 text-2xs text-amber-600 dark:text-amber-400">{docDefaultsNotice}</p>}
              </FormField>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <FormField label="Discount">
                <div className="flex items-center gap-2">
                  <div className="seg" role="group" aria-label="Discount type">
                    {(['K', '%'] as const).map(m => (
                      <button
                        key={m}
                        type="button"
                        aria-pressed={docDiscountMode === m}
                        onClick={() => setDocDiscountMode(m)}
                        className={docDiscountMode === m ? 'on' : ''}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                  <input
                    type="number"
                    min={0}
                    max={docDiscountMode === '%' ? 100 : undefined}
                    step="any"
                    value={docDiscountValue}
                    onChange={e => setDocDiscountValue(e.target.value)}
                    placeholder={docDiscountMode === '%' ? '0%' : '0.00'}
                    aria-label="Discount value"
                    className="app-input app-input-mono"
                  />
                </div>
              </FormField>
              <FormField label="Other Charges">
                <input type="number" min={0} step="any" value={docOtherCharges} onChange={e => setDocOtherCharges(e.target.value)} placeholder="0.00" className="app-input app-input-mono" />
              </FormField>
            </div>

            {docApprovalNotice && (
              <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-caption text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300">
                {docApprovalNotice}
              </div>
            )}

            {docMode !== 'estimate' && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <FormField label="Currency">
                  <select
                    value={docCurrency}
                    onChange={e => {
                      setDocCurrency(e.target.value);
                      if (e.target.value === baseCurrency) setDocExchangeRate('1');
                      else {
                        const known = fxRateFor(e.target.value);
                        if (known) setDocExchangeRate(String(known));
                      }
                    }}
                    className="app-input"
                  >
                    {fxOptions.map(o => (
                      <option key={o.code} value={o.code}>{o.label}</option>
                    ))}
                  </select>
                </FormField>
                {docCurrency !== baseCurrency && (
                  <FormField label={`FX Rate (to ${baseCurrency})`}>
                    <input type="number" step="0.0001" value={docExchangeRate} onChange={e => setDocExchangeRate(e.target.value)} className="app-input app-input-mono" />
                  </FormField>
                )}
                {docMode === 'sales_receipt' && (
                  <FormField label="Payment Method" required>
                    <FinancialAccountSelector
                      accounts={financialAccounts}
                      loading={financialAccountsLoading}
                      error={financialAccountsError}
                      onRetry={reloadFinancialAccounts}
                      value={docDepositAcctId}
                      onChange={val => setDocDepositAcctId(Number(val) || 0)}
                      includeUndeposited
                      filterCurrencyCode={docCurrency}
                      required
                      className="app-input"
                      ariaLabel="Payment Method"
                    />
                  </FormField>
                )}
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-slate-700 dark:text-slate-300">
                <span>Line Items (Raw materials excluded from invoicing)</span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setDocLines(prev => [...prev, { itemId: '', description: '', quantity: '1', rate: '0', unitCost: '0', taxable: true }])}
                  icon={<Plus className="w-3.5 h-3.5" />}
                >
                  Add Line
                </Button>
              </div>
              {docLines.map((line, idx) => (
                <div key={idx} className="grid grid-cols-1 min-[600px]:grid-cols-12 gap-2 items-center p-2.5 rounded-lg bg-slate-50 dark:bg-white/[0.03] border border-slate-200 dark:border-white/[0.07]">
                  <div className="min-[600px]:col-span-3">
                    <select value={line.itemId} onChange={e => handleSelectItemOnLine(idx, e.target.value)} className="app-input">
                      <option value="">Custom / Freeform</option>
                      {invoiceableItems.map(it => (
                        <option key={it.id} value={it.id}>{it.name}</option>
                      ))}
                    </select>
                  </div>
                  <div className="min-[600px]:col-span-4">
                    <input type="text" placeholder="Description" value={line.description} onChange={e => setDocLines(prev => prev.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x)))} className="app-input" required />
                  </div>
                  <div className="min-[600px]:col-span-5 grid grid-cols-12 gap-2 items-center">
                    <div className="col-span-5">
                      <input type="number" step="0.01" placeholder="Qty" value={line.quantity} onChange={e => setDocLines(prev => prev.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x)))} className="app-input app-input-mono text-right" />
                    </div>
                    <div className="col-span-5">
                      <input type="number" step="0.01" placeholder="Rate" value={line.rate} onChange={e => setDocLines(prev => prev.map((x, i) => (i === idx ? { ...x, rate: e.target.value } : x)))} className="app-input app-input-mono text-right" />
                    </div>
                    <div className="col-span-2 text-center">
                      <input type="checkbox" checked={line.taxable} title="Taxable" aria-label={`Line ${idx + 1} taxable`} onChange={e => setDocLines(prev => prev.map((x, i) => (i === idx ? { ...x, taxable: e.target.checked } : x)))} />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <FormField label="Memo / Notes">
              <input type="text" value={docNotes} onChange={e => setDocNotes(e.target.value)} className="app-input" />
            </FormField>

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-caption dark:border-white/[0.08] dark:bg-white/[0.03] space-y-1">
              <div className="flex justify-between text-slate-600 dark:text-slate-300">
                <span>Subtotal</span>
                <span className="font-mono tabular-nums">{formatCurrency(fallbackDocSummary.gross, docCurrency)}</span>
              </div>
              {fallbackDocSummary.discountAmt > 0 && (
                <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                  <span>
                    {docDiscountMode === '%' && fallbackDocSummary.rawDisc > 0
                      ? `Discount (${Math.min(100, fallbackDocSummary.rawDisc)}%)`
                      : 'Discount'}
                  </span>
                  <span className="font-mono tabular-nums">-{formatCurrency(fallbackDocSummary.discountAmt, docCurrency)}</span>
                </div>
              )}
              {fallbackDocSummary.otherAmt > 0 && (
                <div className="flex justify-between text-slate-600 dark:text-slate-300">
                  <span>Other Charges</span>
                  <span className="font-mono tabular-nums">{formatCurrency(fallbackDocSummary.otherAmt, docCurrency)}</span>
                </div>
              )}
              {fallbackDocSummary.taxAmt > 0 && (
                <div className="flex justify-between text-slate-600 dark:text-slate-300">
                  <span>Tax ({Number(docTaxRate) || 0}%)</span>
                  <span className="font-mono tabular-nums">{formatCurrency(fallbackDocSummary.taxAmt, docCurrency)}</span>
                </div>
              )}
              <div className="flex justify-between border-t border-slate-200 pt-1 font-semibold text-slate-900 dark:border-white/[0.08] dark:text-white">
                <span>Total</span>
                <span className="font-mono tabular-nums">{formatCurrency(fallbackDocSummary.total, docCurrency)}</span>
              </div>
              {fallbackDocSummary.discountExceedsSubtotal && (
                <p className="text-2xs font-medium text-rose-600 dark:text-rose-400">
                  Discount cannot exceed the document subtotal.
                </p>
              )}
            </div>
          </ModalBody>
          <ModalFooter
            onCancel={() => setIsDocModalOpen(false)}
            form="ar-doc-form"
            submitLabel={docMode === 'estimate' ? 'Save Quote' : 'Post to General Ledger'}
            busy={busy || fallbackDocSummary.discountExceedsSubtotal}
          />
        </form>
      </ModalShell>

      <ModalShell open={isPaymentModalOpen} onClose={() => setIsPaymentModalOpen(false)} size="2xl" titleId="ar-payment-modal-title">
        <ModalHeader
          titleId="ar-payment-modal-title"
          title="Receive Customer Payment"
          icon={<DollarSign className="h-4 w-4" />}
          tone="emerald"
          onClose={() => setIsPaymentModalOpen(false)}
        />
        <form id="ar-payment-form" onSubmit={handleSubmitPayment} className="flex min-h-0 flex-1 flex-col">
          <ModalBody>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <FormField label="Customer">
                <select value={pmtCustomerId} onChange={e => { setPmtCustomerId(Number(e.target.value)); setPmtAllocations({}); }} className="app-input">
                  {customers.map(c => (<option key={c.id} value={c.id}>{c.companyName}</option>))}
                </select>
              </FormField>
              <FormField label="Payment Date">
                <input type="date" value={pmtDate} onChange={e => setPmtDate(e.target.value)} className="app-input app-input-mono" />
              </FormField>
              <FormField label="Payment Method" required>
                <FinancialAccountSelector
                  accounts={financialAccounts}
                  loading={financialAccountsLoading}
                  error={financialAccountsError}
                  onRetry={reloadFinancialAccounts}
                  value={pmtDepositAcctId}
                  onChange={val => setPmtDepositAcctId(Number(val) || 0)}
                  includeUndeposited
                  filterCurrencyCode={pmtCurrency}
                  required
                  className="app-input"
                  ariaLabel="Payment Method"
                />
              </FormField>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <FormField label="Reference #">
                <input type="text" value={pmtRef} onChange={e => setPmtRef(e.target.value)} placeholder="Optional reference" className="app-input" />
              </FormField>
              <FormField label="Currency">
                <select value={pmtCurrency} onChange={e => setPmtCurrency(e.target.value)} className="app-input">
                  {fxOptions.map(o => (<option key={o.code} value={o.code}>{o.code}</option>))}
                </select>
              </FormField>
              {pmtCurrency !== baseCurrency && (
                <FormField label="FX Rate">
                  <input type="number" step="0.0001" value={pmtExchangeRate} onChange={e => setPmtExchangeRate(e.target.value)} className="app-input app-input-mono" />
                </FormField>
              )}
              <FormField label={`Total Payment (${pmtCurrency})`}>
                <input type="number" step="0.01" value={pmtAmount} onChange={e => setPmtAmount(e.target.value)} placeholder="Auto or override" className="app-input app-input-mono font-bold" />
              </FormField>
            </div>
            <div className="surface overflow-hidden">
              <div className="surface-header !py-2.5 text-2xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Open Customer Invoices
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-48 overflow-y-auto text-xs">
                {openInvoicesForPmtCust.length === 0 ? (
                  <div className="p-4 text-center text-slate-500 dark:text-slate-400">No open invoices for this customer (amount posts as unapplied credit).</div>
                ) : (
                  openInvoicesForPmtCust.map(inv => (
                    <div key={inv.id} className="p-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <RecordNumberLink
                          number={inv.invoiceNumber}
                          onClick={() => {
                            setIsPaymentModalOpen(false);
                            openInvoiceRecord({ invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, tab: 'invoices', mode: 'highlight' });
                          }}
                        />
                        <div className="text-2xs text-slate-500">Due {inv.dueDate} · Balance: {formatCurrency(inv.balanceDue, currency)}</div>
                      </div>
                      <input type="number" step="0.01" value={pmtAllocations[inv.id] || ''} placeholder="0.00" onChange={e => setPmtAllocations(prev => ({ ...prev, [inv.id]: e.target.value }))} className="app-input app-input-mono w-full min-[480px]:w-32 text-right" />
                    </div>
                  ))
                )}
              </div>
            </div>
          </ModalBody>
          <ModalFooter
            onCancel={() => setIsPaymentModalOpen(false)}
            form="ar-payment-form"
            submitLabel="Record Payment"
            tone="emerald"
            busy={busy}
          />
        </form>
      </ModalShell>

      <ModalShell open={isCreditMemoOpen} onClose={() => setIsCreditMemoOpen(false)} size="md" titleId="ar-cm-modal-title">
        <ModalHeader
          titleId="ar-cm-modal-title"
          title="Issue Credit Memo"
          icon={<Scissors className="h-4 w-4" />}
          tone="amber"
          onClose={() => setIsCreditMemoOpen(false)}
        />
        <form id="ar-cm-form" onSubmit={handleCreateCreditMemo} className="flex min-h-0 flex-1 flex-col">
          <ModalBody>
            <FormField label="Customer">
              <select value={cmCustomerId} onChange={e => setCmCustomerId(Number(e.target.value))} className="app-input">
                {customers.map(c => <option key={c.id} value={c.id}>{c.companyName}</option>)}
              </select>
            </FormField>
            <FormField label="Reason / Line Description" required>
              <input type="text" value={cmDescription} onChange={e => setCmDescription(e.target.value)} className="app-input" required />
            </FormField>
            <div className="grid grid-cols-1 min-[480px]:grid-cols-3 gap-2">
              <FormField label="Qty"><input type="number" value={cmQuantity} onChange={e => setCmQuantity(e.target.value)} className="app-input app-input-mono" /></FormField>
              <FormField label="Unit Credit"><input type="number" step="0.01" value={cmRate} onChange={e => setCmRate(e.target.value)} className="app-input app-input-mono" /></FormField>
              <FormField label="Tax %"><input type="number" step="0.01" value={cmTaxRate} onChange={e => setCmTaxRate(e.target.value)} className="app-input app-input-mono" /></FormField>
            </div>
            <FormField label="Memo">
              <input type="text" value={cmMemo} onChange={e => setCmMemo(e.target.value)} className="app-input" />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setIsCreditMemoOpen(false)}
            form="ar-cm-form"
            submitLabel="Issue Credit Memo"
            busy={busy}
          />
        </form>
      </ModalShell>

      <ModalShell open={Boolean(applyCmTarget)} onClose={() => setApplyCmTarget(null)} size="md" titleId="ar-apply-cm-modal-title">
        <ModalHeader
          titleId="ar-apply-cm-modal-title"
          title={applyCmTarget ? `Apply ${applyCmTarget.creditNumber}` : 'Apply Credit Memo'}
          icon={<Scissors className="h-4 w-4" />}
          tone="brand"
          onClose={() => setApplyCmTarget(null)}
        />
        <form id="ar-apply-cm-form" onSubmit={handleApplyCreditMemo} className="flex min-h-0 flex-1 flex-col">
          <ModalBody>
            <FormField label="Target Open Invoice" required>
              <select value={applyCmInvoiceId} onChange={e => setApplyCmInvoiceId(Number(e.target.value))} className="app-input" required>
                <option value={0}>Select invoice...</option>
                {applyCmTarget && invoices.filter(i => i.customerId === applyCmTarget.customerId && i.status !== 'voided' && i.balanceDue > 0).map(i => (
                  <option key={i.id} value={i.id}>{i.invoiceNumber} (Due: {formatCurrency(i.balanceDue, currency)})</option>
                ))}
              </select>
            </FormField>
            <FormField label="Amount to Apply" required>
              <input type="number" step="0.01" value={applyCmAmount} onChange={e => setApplyCmAmount(e.target.value)} className="app-input app-input-mono" required />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setApplyCmTarget(null)}
            form="ar-apply-cm-form"
            submitLabel="Apply Credit"
            disabled={!applyCmInvoiceId}
            busy={busy}
          />
        </form>
      </ModalShell>

      <ModalShell
        open={isRecurringModalOpen}
        onClose={() => {
          setIsRecurringModalOpen(false);
          setEditingRecurring(null);
        }}
        size="md"
        titleId="ar-recurring-modal-title"
      >
        <ModalHeader
          titleId="ar-recurring-modal-title"
          title={editingRecurring ? 'Edit Recurring Invoice Schedule' : 'New Recurring Invoice Schedule'}
          icon={<Repeat className="h-4 w-4" />}
          tone="brand"
          onClose={() => {
            setIsRecurringModalOpen(false);
            setEditingRecurring(null);
          }}
        />
        <form id="ar-recurring-form" onSubmit={handleCreateRecurring} className="flex min-h-0 flex-1 flex-col">
          <ModalBody>
            <FormField label="Customer">
              <select value={recCustomerId} onChange={e => setRecCustomerId(Number(e.target.value))} className="app-input">
                {customers.map(c => <option key={c.id} value={c.id}>{c.companyName}</option>)}
              </select>
            </FormField>
            <div className="grid grid-cols-1 min-[480px]:grid-cols-2 gap-2">
              <FormField label="Frequency">
                <select value={recFreq} onChange={e => setRecFreq(e.target.value as any)} className="app-input">
                  <option value="weekly">Weekly</option>
                  <option value="biweekly">Biweekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="quarterly">Quarterly</option>
                  <option value="annual">Annual</option>
                </select>
              </FormField>
              <FormField label="Start / Next Due Date">
                <input type="date" value={recStartDate} onChange={e => setRecStartDate(e.target.value)} className="app-input app-input-mono" />
              </FormField>
            </div>
            <FormField label="Line Description" required>
              <input type="text" value={recDesc} onChange={e => setRecDesc(e.target.value)} className="app-input" required />
            </FormField>
            <div className="grid grid-cols-1 min-[480px]:grid-cols-3 gap-2">
              <FormField label="Qty"><input type="number" value={recQty} onChange={e => setRecQty(e.target.value)} className="app-input app-input-mono" /></FormField>
              <FormField label="Rate"><input type="number" step="0.01" value={recRate} onChange={e => setRecRate(e.target.value)} className="app-input app-input-mono" /></FormField>
              <FormField label="Tax %"><input type="number" step="0.01" value={recTaxRate} onChange={e => setRecTaxRate(e.target.value)} className="app-input app-input-mono" /></FormField>
            </div>
          </ModalBody>
          <ModalFooter
            onCancel={() => {
              setIsRecurringModalOpen(false);
              setEditingRecurring(null);
            }}
            form="ar-recurring-form"
            submitLabel={editingRecurring ? 'Save Changes' : 'Save Schedule'}
            busy={busy}
          />
        </form>
      </ModalShell>

      {depositModalInvoice && (
        <ApplyCustomerDepositModal
          invoice={depositModalInvoice}
          isOpen={true}
          onClose={() => setDepositModalInvoice(null)}
          onSuccess={loadData}
        />
      )}
      {writeOffModalInvoice && (
        <WriteOffBalanceModal
          invoice={writeOffModalInvoice}
          isOpen={true}
          onClose={() => setWriteOffModalInvoice(null)}
          onSuccess={loadData}
        />
      )}

      <TransactionDetailDrawer
        open={Boolean(detailInvoice)}
        onClose={() => setDetailInvoice(null)}
        backLabel="Invoices"
        title={detailInvoice ? `${detailInvoice.isSalesReceipt ? 'Sales Receipt' : 'Invoice'} ${detailInvoice.invoiceNumber}` : 'Invoice'}
        number={detailInvoice?.invoiceNumber}
        typeLabel={detailInvoice?.isSalesReceipt ? 'Sales Receipt' : 'Invoice'}
        subtitle={
          detailInvoice
            ? (() => {
                const party = resolveInvoicePartyDisplay(detailInvoice, customers);
                const deptPart = party.departmentBranch ? ` · ${party.departmentBranch}` : '';
                return `${party.parentCustomer}${deptPart} · Due ${detailInvoice.dueDate || '—'}`;
              })()
            : undefined
        }
        onOpenFull={detailInvoice ? () => { const id = detailInvoice.id; setDetailInvoice(null); void openWorkspace(id); } : undefined}
        onPrint={detailInvoice ? () => void handleOpenPreview(detailInvoice.isSalesReceipt ? 'sales_receipt' : 'invoice', detailInvoice.id) : undefined}
        sendPayload={
          detailInvoice
            ? {
                documentType: detailInvoice.isSalesReceipt ? 'Sales Receipt' : 'Invoice',
                documentNumber: detailInvoice.invoiceNumber,
                documentKind: detailInvoice.isSalesReceipt ? 'sales_receipt' : 'invoice',
                documentId: detailInvoice.id,
                customerId: detailInvoice.customerId,
                recipientPhone: customers.find((c) => c.id === detailInvoice.customerId)?.phone || undefined,
                recipientEmail: customers.find((c) => c.id === detailInvoice.customerId)?.email || undefined,
                sourceModule: 'invoices_drawer',
                recipientName: detailInvoice.customerName || undefined,
                amountLabel: formatCurrency(detailInvoice.total, currency),
                statusLabel: detailInvoice.status,
                dateLabel: detailInvoice.invoiceDate,
                summaryText: `Balance due: ${formatCurrency(detailInvoice.balanceDue, currency)} (Due ${detailInvoice.dueDate || '—'})`,
              }
            : null
        }
        statusBadge={
          detailInvoice ? (
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-2xs font-bold ${
                detailInvoice.status === 'voided'
                  ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                  : detailInvoice.status === 'paid'
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                    : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {detailInvoice.status}
            </span>
          ) : null
        }
        sections={
          detailInvoice
            ? buildInvoiceSections(
                detailInvoice,
                currency,
                payments,
                (p) => {
                  setDetailInvoice(null);
                  openInvoiceRecord({ paymentId: p.id, paymentNumber: p.paymentNumber, tab: 'payments', mode: 'highlight' });
                },
                customers
              )
            : []
        }
        actions={detailInvoice ? renderInvoiceActions(detailInvoice) : null}
        audit={
          <p className="text-2xs text-slate-500">
            Record-scoped audit requires a backend enhancement (see Phase 3A.1); no client-side filtering of the
            company-wide log is performed.
          </p>
        }
      />

      {rowContextMenu && (() => {
        if (rowContextMenu.type === 'invoice') {
          const inv = rowContextMenu.record as ApiInvoice;
          const defs = buildInvoiceActionDefinitions(inv);
          const ctx = buildInvoiceActionContext(inv, pendingActionId);
          const resolved = resolveActions(defs, ctx);
          return resolved.length > 0 ? (
            <TransactionContextMenu<ApiInvoice>
              label={`Actions for ${inv.invoiceNumber}`}
              actions={resolved}
              executionContext={ctx}
              idempotencyRecordKey={inv.id}
              notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
              point={{ x: rowContextMenu.x, y: rowContextMenu.y }}
              onClose={() => setRowContextMenu(null)}
              onExecuteAction={async (action) => {
                const actionKey = `invoice:${inv.id}:${action.definition.id}`;
                setPendingActionId(actionKey);
                try {
                  const freshCtx = buildInvoiceActionContext(inv, null);
                  const freshEval = resolveActions([action.definition], freshCtx)[0];
                  if (!freshEval || !isActionExecutable(freshEval)) throw new Error(freshEval?.evaluation?.reason || 'Action is no longer available');
                  const def = freshEval.definition;
                  let reason: string | undefined;
                  const confirmation = freshEval.evaluation.confirmation || (typeof def.confirmation === 'function' ? def.confirmation(freshCtx, def) : def.confirmation);
                  if (confirmation) {
                    const res = await confirmActionModal(confirmation);
                    if (!res.confirmed) return;
                    reason = res.reason;
                  }
                  if (typeof def.execute === 'function') await def.execute(freshCtx, { notify: (m, t) => triggerShortcutNotice(m, t), reason });
                } catch (err: any) {
                  setErrorMsg(err?.message || 'Action failed');
                  triggerShortcutNotice(err?.message || 'Action failed', 'error');
                } finally {
                  setPendingActionId(null);
                }
              }}
            />
          ) : null;
        }
        const est = rowContextMenu.record;
        const defs = buildEstimateActionDefinitions(est);
        const ctx = buildEstimateActionContext(est, pendingActionId);
        const resolved = resolveActions(defs, ctx);
        return resolved.length > 0 ? (
          <AdvancedActionsMenu<any>
            label={`Actions for ${est.estimateNumber}`}
            actions={resolved}
            pendingActionId={pendingActionId}
            executionContext={ctx}
            idempotencyRecordKey={est.id}
            notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
            hideTrigger
            contextPoint={{ x: rowContextMenu.x, y: rowContextMenu.y }}
            onContextClose={() => setRowContextMenu(null)}
            onExecuteAction={async (action) => {
              const actionKey = `estimate:${est.id}:${action.definition.id}`;
              setPendingActionId(actionKey);
              try {
                const freshCtx = buildEstimateActionContext(est, null);
                const freshEval = resolveActions([action.definition], freshCtx)[0];
                if (!freshEval || !isActionExecutable(freshEval)) throw new Error(freshEval?.evaluation?.reason || 'Action is no longer available');
                const def = freshEval.definition;
                let reason: string | undefined;
                const confirmation = freshEval.evaluation.confirmation || (typeof def.confirmation === 'function' ? def.confirmation(freshCtx, def) : def.confirmation);
                if (confirmation) {
                  const res = await confirmActionModal(confirmation);
                  if (!res.confirmed) return;
                  reason = res.reason;
                }
                if (typeof def.execute === 'function') await def.execute(freshCtx, { notify: (m, t) => triggerShortcutNotice(m, t), reason });
              } catch (err: any) {
                setErrorMsg(err?.message || 'Action failed');
                triggerShortcutNotice(err?.message || 'Action failed', 'error');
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

    </PageShell>
  );
};
