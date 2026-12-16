import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import {
  Archive,
  FileText,
  GitBranch,
  History,
  Layers,
  Printer,
  RefreshCw,
  Send,
} from 'lucide-react';
import { Button, DataTableShell, EmptyState, InlineAlert, LoadingState, StatusBadge } from '../common/ui';
import { RecordNumberLink } from '../common/RecordNumberLink';
import { SendDocumentModal, type SendDocumentPayload } from '../modals/SendDocumentModal';
import { generatePdfFileFromPrimeDoc } from '../../services/whatsappDelivery';
import { ApiCustomer, commercialApi } from '../../services/commercialApi';
import { customerBranchApi, type CustomerBranch } from '../../services/v2Api';
import { navigateByRecordReference } from '../../services/recordNavigation';

export interface CustomerStatementWorkspaceProps {
  /** Pre-selected customer ID (numeric). */
  customerId?: number | null;
  /** Lock customer selector (e.g., when opened inside Customer Center for a specific customer). */
  lockCustomer?: boolean;
  /** Optional customer list override (e.g., passed from Customer Center). */
  customersOverride?: ApiCustomer[];
  /** Initial period start date (YYYY-MM-DD). */
  initialPeriodStart?: string;
  /** Initial period end date (YYYY-MM-DD). */
  initialPeriodEnd?: string;
  /** Initial statement type. */
  initialStatementType?: 'individual' | 'consolidated';
  /** Initial branch ID (null = Head Office). */
  initialBranchId?: number | null;
  /** When true, persists an archive snapshot on initial load of the selected scope/period. */
  saveSnapshotOnOpen?: boolean;
  /** Callback fired whenever a snapshot is archived or emailed. */
  onHistoryChanged?: () => void;
  /** Callback fired before navigating to a linked invoice/payment/credit memo (e.g., close parent modal). */
  onNavigateRecord?: () => void;
  /** Whether to show the Statement History archive table below the statement. */
  showHistory?: boolean;
  /** Visual layout density ('page' | 'modal'). */
  layout?: 'page' | 'modal';
  /** Trigger key to force reload when modal opens. */
  active?: boolean;
  /** Optional callback fired whenever the selected customer changes. */
  onCustomerChange?: (customerId: number) => void;
}

type AgingBucketKey = 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90plus';

export const CustomerStatementWorkspace: React.FC<CustomerStatementWorkspaceProps> = ({
  customerId,
  lockCustomer = false,
  customersOverride,
  initialPeriodStart,
  initialPeriodEnd,
  initialStatementType,
  initialBranchId,
  saveSnapshotOnOpen = false,
  onHistoryChanged,
  onNavigateRecord,
  showHistory = true,
  layout = 'modal',
  active = true,
  onCustomerChange,
}) => {
  const accounting = useAccounting();
  const ctxCustomers = accounting.customers ?? [];
  const invoices = accounting.invoices ?? [];
  const companyProfile = accounting.companyProfile;
  const openPrimePreview = accounting.openPrimePreview;
  const setCurrentView = accounting.setCurrentView;
  const triggerShortcutNotice = accounting.triggerShortcutNotice;
  const { hasPermission } = useAuth();
  const canSendStatements = hasPermission('statements:send');

  const currency = companyProfile.currency || 'K';
  const today = useMemo(() => new Date().toISOString().split('T')[0], []);
  const defaultStart = initialPeriodStart || `${today.slice(0, 7)}-01`;
  const defaultEnd = initialPeriodEnd || today;

  const [fetchedCustomers, setFetchedCustomers] = useState<ApiCustomer[] | null>(null);
  const customerList = useMemo(() => {
    if (customersOverride && customersOverride.length > 0) return customersOverride;
    if (fetchedCustomers && fetchedCustomers.length > 0) return fetchedCustomers;
    return ctxCustomers;
  }, [customersOverride, fetchedCustomers, ctxCustomers]);

  const [selectedCustId, setSelectedCustId] = useState<string>(() =>
    customerId != null ? String(customerId) : customerList[0]?.id ? String(customerList[0].id) : ''
  );
  const [periodStart, setPeriodStart] = useState(defaultStart);
  const [periodEnd, setPeriodEnd] = useState(defaultEnd);
  const [statementType, setStatementType] = useState<'individual' | 'consolidated'>(
    initialStatementType || 'individual'
  );
  const [selectedBranchId, setSelectedBranchId] = useState<string>(
    initialBranchId != null ? String(initialBranchId) : ''
  );

  const [branches, setBranches] = useState<CustomerBranch[]>([]);
  const [liveStatement, setLiveStatement] = useState<any | null>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [loadingStatement, setLoadingStatement] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [statementError, setStatementError] = useState<string | null>(null);
  const [drill, setDrill] = useState<AgingBucketKey | null>(null);
  const [sendStatementDoc, setSendStatementDoc] = useState<SendDocumentPayload | null>(null);
  const initialSnapshotDoneRef = useRef(false);

  // Refresh live customer directory when used as a standalone workspace without override
  useEffect(() => {
    if (!active || customersOverride) return;
    let cancelled = false;
    commercialApi
      .listCustomers()
      .then(list => {
        if (!cancelled && Array.isArray(list)) {
          setFetchedCustomers(list);
        }
      })
      .catch(() => {
        // Fallback to AccountingContext customers silently
      });
    return () => {
      cancelled = true;
    };
  }, [active, customersOverride]);

  // Sync incoming customer / period / scope props when opened
  useEffect(() => {
    if (!active) {
      initialSnapshotDoneRef.current = false;
      return;
    }
    if (customerId != null) {
      setSelectedCustId(String(customerId));
    }
    if (initialPeriodStart) setPeriodStart(initialPeriodStart);
    if (initialPeriodEnd) setPeriodEnd(initialPeriodEnd);
    if (initialStatementType) setStatementType(initialStatementType);
    if (initialBranchId !== undefined) {
      setSelectedBranchId(initialBranchId != null ? String(initialBranchId) : '');
    }
  }, [active, customerId, initialPeriodStart, initialPeriodEnd, initialStatementType, initialBranchId]);

  useEffect(() => {
    if (!selectedCustId && customerList[0]?.id) {
      setSelectedCustId(String(customerList[0].id));
    }
  }, [customerList, selectedCustId]);

  const customer = useMemo(
    () => customerList.find(c => String(c.id) === selectedCustId) || customerList[0] || null,
    [customerList, selectedCustId]
  );
  const numericCustomerId = customer ? Number(customer.id) : NaN;
  const hasNumericCustomer = Number.isInteger(numericCustomerId) && numericCustomerId > 0;

  useEffect(() => {
    if (active && hasNumericCustomer) {
      onCustomerChange?.(numericCustomerId);
    }
  }, [active, hasNumericCustomer, numericCustomerId, onCustomerChange]);

  const refreshHistory = useCallback(async (custId: number) => {
    if (!showHistory) return;
    try {
      const list = await commercialApi.listCustomerStatements(custId);
      setHistory(Array.isArray(list) ? list : []);
    } catch {
      setHistory([]);
    }
  }, [showHistory]);

  useEffect(() => {
    if (!active || !hasNumericCustomer) {
      setBranches([]);
      setHistory([]);
      return;
    }
    let cancelled = false;
    customerBranchApi
      .list(numericCustomerId, false)
      .then(res => {
        if (!cancelled) setBranches(res?.branches || []);
      })
      .catch(() => {
        if (!cancelled) setBranches([]);
      });
    if (showHistory) {
      commercialApi
        .listCustomerStatements(numericCustomerId)
        .then(list => {
          if (!cancelled) setHistory(Array.isArray(list) ? list : []);
        })
        .catch(() => {
          if (!cancelled) setHistory([]);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [active, hasNumericCustomer, numericCustomerId, showHistory]);

  const computeScopeParams = useCallback(
    (typeOverride?: 'individual' | 'consolidated', branchIdOverride?: number | null) => {
      const targetType = typeOverride ?? statementType;
      const branchNum =
        targetType === 'consolidated'
          ? null
          : branchIdOverride !== undefined
            ? branchIdOverride
            : selectedBranchId
              ? Number(selectedBranchId)
              : null;
      const scope: 'individual' | 'head_office' | 'branch' | 'consolidated' =
        targetType === 'consolidated'
          ? 'consolidated'
          : branches.length > 0
            ? branchNum != null
              ? 'branch'
              : 'head_office'
            : 'individual';
      return { targetType, branchNum, scope };
    },
    [statementType, selectedBranchId, branches.length]
  );

  const loadStatement = useCallback(
    async (opts?: { saveSnapshot?: boolean }) => {
      if (!active || !hasNumericCustomer) {
        setLiveStatement(null);
        setStatementError(null);
        return null;
      }
      const saveSnapshot = Boolean(opts?.saveSnapshot);
      if (saveSnapshot) setArchiving(true);
      else setLoadingStatement(true);
      setStatementError(null);
      const { targetType, branchNum, scope } = computeScopeParams();
      try {
        const stmt = await commercialApi.getCustomerStatement(numericCustomerId, {
          periodStart,
          periodEnd: periodEnd || today,
          statementType: targetType,
          scope,
          branchId: branchNum,
          saveSnapshot,
        });
        setLiveStatement(stmt);
        if (saveSnapshot) {
          await refreshHistory(numericCustomerId);
          onHistoryChanged?.();
        }
        return stmt;
      } catch (err: any) {
        setLiveStatement(null);
        setStatementError(err?.message || 'Unable to load customer statement');
        return null;
      } finally {
        setLoadingStatement(false);
        setArchiving(false);
      }
    },
    [
      active,
      hasNumericCustomer,
      numericCustomerId,
      periodStart,
      periodEnd,
      today,
      computeScopeParams,
      refreshHistory,
      onHistoryChanged,
    ]
  );

  useEffect(() => {
    if (!active || !hasNumericCustomer) {
      setLiveStatement(null);
      setStatementError(null);
      return;
    }
    let cancelled = false;
    const shouldSaveOnThisLoad = saveSnapshotOnOpen && !initialSnapshotDoneRef.current;
    if (shouldSaveOnThisLoad) {
      initialSnapshotDoneRef.current = true;
    }

    setLoadingStatement(true);
    setStatementError(null);
    const { targetType, branchNum, scope } = computeScopeParams();

    commercialApi
      .getCustomerStatement(numericCustomerId, {
        periodStart,
        periodEnd: periodEnd || today,
        statementType: targetType,
        scope,
        branchId: branchNum,
        saveSnapshot: shouldSaveOnThisLoad,
      })
      .then(stmt => {
        if (cancelled) return;
        setLiveStatement(stmt);
        if (shouldSaveOnThisLoad) {
          void refreshHistory(numericCustomerId);
          onHistoryChanged?.();
        }
      })
      .catch(err => {
        if (cancelled) return;
        setLiveStatement(null);
        setStatementError(err?.message || null);
      })
      .finally(() => {
        if (!cancelled) setLoadingStatement(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    active,
    hasNumericCustomer,
    numericCustomerId,
    periodStart,
    periodEnd,
    today,
    computeScopeParams,
    saveSnapshotOnOpen,
    refreshHistory,
    onHistoryChanged,
  ]);

  const activeCurrency = liveStatement?.currencyCode || (customer as any)?.currencyCode || currency;
  const activeCurrencySymbol = getCurrencySymbol(activeCurrency);
  const asOf = periodEnd || today;
  const num = (v: any) => (typeof v === 'number' ? v : Number(v) || 0);
  const dayDiff = (due: string) =>
    Math.floor((new Date(`${asOf}T00:00:00`).getTime() - new Date(`${due}T00:00:00`).getTime()) / 86400000);

  const fallbackModel = useMemo(() => {
    const custKey = customer ? String(customer.id) : '';
    const customerInvoices = invoices.filter(
      i => String(i.customerId) === custKey && String((i as any).status) !== 'voided'
    );
    const opening = customerInvoices
      .filter(i => i.date < periodStart)
      .reduce((s, i) => s + num(i.total), 0);
    const txns: Array<{
      date: string;
      ref: string;
      desc: string;
      type: string;
      recordId?: number;
      recordType?: string;
      debit: number;
      credit: number;
      runningBalance: number;
      accountLabel?: string;
    }> = [];
    customerInvoices
      .filter(i => i.date >= periodStart && i.date <= asOf)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      .forEach(i =>
        txns.push({
          date: i.date,
          ref: i.invoiceNumber,
          desc: 'Invoice',
          type: 'invoice',
          recordId: Number(i.id),
          recordType: 'invoice',
          debit: num(i.total),
          credit: 0,
          runningBalance: 0,
        })
      );
    let running = opening;
    for (const t of txns) {
      running = Number((running + t.debit - t.credit).toFixed(2));
      t.runningBalance = running;
    }
    const closing = running;

    const agingBuckets: Record<
      AgingBucketKey,
      { amount: number; invoices: Array<{ ref: string; due: string; outstanding: number; days: number }> }
    > = {
      current: { amount: 0, invoices: [] },
      d1_30: { amount: 0, invoices: [] },
      d31_60: { amount: 0, invoices: [] },
      d61_90: { amount: 0, invoices: [] },
      d90plus: { amount: 0, invoices: [] },
    };
    for (const inv of customerInvoices) {
      if (String(inv.status) === 'voided' || inv.balanceDue <= 0 || inv.date > asOf) continue;
      const days = dayDiff(inv.dueDate);
      const key: AgingBucketKey =
        days <= 0 ? 'current' : days <= 30 ? 'd1_30' : days <= 60 ? 'd31_60' : days <= 90 ? 'd61_90' : 'd90plus';
      agingBuckets[key].amount += inv.balanceDue;
      agingBuckets[key].invoices.push({
        ref: inv.invoiceNumber,
        due: inv.dueDate,
        outstanding: inv.balanceDue,
        days: Math.max(0, days),
      });
    }
    return {
      opening,
      closing,
      txns,
      agingBuckets,
      totalBalance: customer?.balance || closing,
    };
  }, [invoices, customer, periodStart, asOf]);

  const isConsolidated = liveStatement
    ? liveStatement.statementType === 'consolidated'
    : statementType === 'consolidated';
  const hasBranches = Boolean(liveStatement?.hasBranches) || branches.length > 0;
  const selectedBranchObj = selectedBranchId
    ? branches.find(b => String(b.id) === selectedBranchId) || null
    : null;
  const scopeLabel = liveStatement?.accountLabel
    ? liveStatement.accountLabel
    : isConsolidated
      ? 'Consolidated Institution Statement'
      : hasBranches
        ? selectedBranchObj
          ? `${selectedBranchObj.branchName}${selectedBranchObj.branchCode ? ` (${selectedBranchObj.branchCode})` : ''}`
          : 'Head Office'
        : customer?.companyName || 'Individual Account';

  const opening = liveStatement ? num(liveStatement.openingBalance) : fallbackModel.opening;
  const closing = liveStatement ? num(liveStatement.closingBalance) : fallbackModel.closing;
  const totalInvoiced = liveStatement
    ? num(liveStatement.totalInvoiced)
    : fallbackModel.txns.reduce((s, t) => s + t.debit, 0);
  const totalCreditsAndPmts = liveStatement
    ? num(liveStatement.totalPaid) + num(liveStatement.totalCredits)
    : fallbackModel.txns.reduce((s, t) => s + t.credit, 0);

  const displayTxns: Array<{
    date: string;
    ref: string;
    desc: string;
    type: string;
    recordId?: number | null;
    recordType?: string;
    debit: number;
    credit: number;
    runningBalance: number;
    accountLabel?: string;
    branchId?: number | null;
    branchName?: string | null;
    branchCode?: string | null;
    accountKey?: string;
    isCrossBranch?: boolean;
    payerBranchLabel?: string | null;
    targetBranchLabel?: string | null;
    confirmedByUsername?: string | null;
  }> = liveStatement
    ? (liveStatement.lines || []).map((l: any) => ({
        date: l.date,
        ref: l.number,
        desc: l.description || l.type || 'Transaction',
        type: l.type || 'transaction',
        recordId: l.recordId ?? null,
        recordType: l.recordType || l.type,
        debit: num(l.charge),
        credit: num(l.credit),
        runningBalance: num(l.runningBalance),
        accountKey: l.accountKey,
        accountLabel: l.accountLabel || l.branchName || 'Head Office',
        branchId: l.branchId ?? null,
        branchName: l.branchName ?? null,
        branchCode: l.branchCode ?? null,
        isCrossBranch: Boolean(l.isCrossBranch),
        payerBranchLabel: l.payerBranchLabel || null,
        targetBranchLabel: l.targetBranchLabel || null,
        confirmedByUsername: l.confirmedByUsername || null,
      }))
    : fallbackModel.txns;

  // Merge live aging amounts with fallback open invoice drilldown where applicable
  const agingMap: Record<
    AgingBucketKey,
    { amount: number; invoices: Array<{ ref: string; due: string; outstanding: number; days: number }> }
  > = liveStatement?.aging
    ? {
        current: { amount: num(liveStatement.aging.current), invoices: fallbackModel.agingBuckets.current.invoices },
        d1_30: { amount: num(liveStatement.aging.days1To30), invoices: fallbackModel.agingBuckets.d1_30.invoices },
        d31_60: { amount: num(liveStatement.aging.days31To60), invoices: fallbackModel.agingBuckets.d31_60.invoices },
        d61_90: { amount: num(liveStatement.aging.days61To90), invoices: fallbackModel.agingBuckets.d61_90.invoices },
        d90plus: { amount: num(liveStatement.aging.daysOver90), invoices: fallbackModel.agingBuckets.d90plus.invoices },
      }
    : fallbackModel.agingBuckets;
  const agingTotal = Object.values(agingMap).reduce((s, b) => s + b.amount, 0);
  const accountBreakdowns: any[] =
    isConsolidated && Array.isArray(liveStatement?.accounts) ? liveStatement.accounts : [];

  const buildPdfPayload = () => {
    const stmtCode = `STMT-${(customer as any)?.customerCode || customer?.id || '0'}`;
    return {
      type: 'ACCOUNT_STATEMENT' as const,
      number: stmtCode,
      statementNumber: stmtCode,
      date: asOf,
      clientName: customer?.companyName || '',
      customerName: customer?.companyName || '',
      customerCode: (customer as any)?.customerCode || undefined,
      departmentName:
        (customer as any)?.departmentName ||
        ((customer as any)?.accountRole === 'department' ? customer?.companyName : undefined),
      departmentCode: (customer as any)?.departmentCode || undefined,
      parentSchoolName: (customer as any)?.parentSchoolName || undefined,
      accountNumber: customer?.id,
      address: liveStatement?.billingAddress || customer?.billingAddress || '',
      phone: liveStatement?.customerPhone || customer?.phone || '',
      email: liveStatement?.customerEmail || customer?.email || '',
      statementType: isConsolidated ? ('consolidated' as const) : ('individual' as const),
      statementScope:
        liveStatement?.scope ||
        (isConsolidated ? 'consolidated' : hasBranches ? (selectedBranchId ? 'branch' : 'head_office') : 'individual'),
      accountLabel: scopeLabel,
      headOfficeBalance: liveStatement?.headOfficeBalance,
      accounts: accountBreakdowns.length > 0 ? accountBreakdowns : undefined,
      branchLabel: isConsolidated ? 'Consolidated Institution' : hasBranches ? scopeLabel : undefined,
      branchName: !isConsolidated && selectedBranchObj ? selectedBranchObj.branchName : liveStatement?.branchName || undefined,
      branchAccountCode:
        !isConsolidated && selectedBranchObj
          ? selectedBranchObj.branchCode || undefined
          : liveStatement?.branchCode || undefined,
      branchAddress:
        !isConsolidated && selectedBranchObj
          ? selectedBranchObj.address || undefined
          : liveStatement?.branchAddress || undefined,
      branchPhone:
        !isConsolidated && selectedBranchObj
          ? selectedBranchObj.phone || undefined
          : liveStatement?.branchPhone || undefined,
      openingBalance: opening,
      closingBalance: closing,
      finalBalance: closing,
      startDate: periodStart,
      endDate: asOf,
      totalInvoiced,
      totalReceived: totalCreditsAndPmts,
      totalDebit: totalInvoiced,
      totalCredit: totalCreditsAndPmts,
      currency: activeCurrency,
      transactions: displayTxns.map(t => ({
        date: t.date,
        reference: t.ref,
        description: t.desc,
        debit: t.debit,
        credit: t.credit,
        runningBalance: t.runningBalance,
        accountKey: t.accountKey,
        accountLabel: t.accountLabel,
        branchId: t.branchId ?? null,
        branchName: t.branchName ?? null,
        branchCode: t.branchCode ?? null,
        payerBranchLabel: t.payerBranchLabel,
        targetBranchLabel: t.targetBranchLabel,
        isCrossBranch: t.isCrossBranch,
        confirmedByUsername: t.confirmedByUsername ?? null,
      })),
    };
  };

  const handleArchiveSnapshot = async () => {
    const saved = await loadStatement({ saveSnapshot: true });
    if (saved) {
      triggerShortcutNotice('Statement snapshot archived to history.', 'success');
    }
  };

  const handleOpenSend = async () => {
    if (!customer) return;
    if (!canSendStatements) {
      triggerShortcutNotice('You do not have permission to send statements.', 'warning');
      return;
    }
    const stmt = liveStatement || (await loadStatement({ saveSnapshot: true }));
    if (!stmt) return;
    const pdfData = buildPdfPayload();
    setSendStatementDoc({
      documentType: isConsolidated ? 'Consolidated Institution Statement' : 'Customer Statement',
      documentNumber: pdfData.statementNumber,
      title: `${scopeLabel} (${periodStart} to ${asOf})`,
      documentKind: 'customer_statement',
      documentId: hasNumericCustomer ? numericCustomerId : undefined,
      customerId: hasNumericCustomer ? numericCustomerId : undefined,
      periodStart,
      periodEnd: asOf,
      sourceModule: lockCustomer ? 'customers_statement' : 'customer_statement_workspace',
      recipientName: customer.companyName || customer.name || undefined,
      recipientEmail: liveStatement?.customerEmail || customer.email || undefined,
      recipientPhone: liveStatement?.customerPhone || customer.phone || undefined,
      amountLabel: formatCurrency(closing, activeCurrency),
      dateLabel: `${periodStart} to ${asOf}`,
      summaryText: [
        `Scope: ${scopeLabel}`,
        `Opening Balance: ${formatCurrency(opening, activeCurrency)}`,
        ...(isConsolidated && liveStatement?.headOfficeBalance !== undefined
          ? [`Head Office Balance: ${formatCurrency(num(liveStatement.headOfficeBalance), activeCurrency)}`]
          : []),
        `Closing Balance: ${formatCurrency(closing, activeCurrency)}`,
      ].join('\n'),
      resolvePdfFile: async () =>
        generatePdfFileFromPrimeDoc({
          type: 'ACCOUNT_STATEMENT',
          fileName: `statement-${(customer as any).customerCode || customer.id}-${isConsolidated ? 'consolidated' : selectedBranchObj?.branchCode || 'ho'}-${asOf}.pdf`,
          companyName: companyProfile.name,
          data: pdfData as any,
        }),
      onCustomSend: async () => {
        if (hasNumericCustomer) {
          await refreshHistory(numericCustomerId);
          onHistoryChanged?.();
        }
      },
    });
  };

  const handlePrint = () => {
    if (!customer) {
      triggerShortcutNotice('Select a customer first.', 'warning');
      return;
    }
    const pdfData = buildPdfPayload();
    openPrimePreview(
      'ACCOUNT_STATEMENT',
      pdfData,
      `${isConsolidated ? 'Consolidated Statement' : `Statement (${scopeLabel})`} — ${customer.companyName || customer.name || ''}`
    );
  };

  const toolbarClasses =
    layout === 'page'
      ? 'surface p-4 space-y-3 text-body no-print'
      : 'px-4 min-[600px]:px-5 py-3 bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-white/[0.07] space-y-2.5 text-body no-print';

  const bodyPadding = layout === 'page' ? 'surface p-4 min-[600px]:p-8 space-y-6 text-body bg-white text-slate-900 font-sans' : 'p-4 min-[600px]:p-8 space-y-6 overflow-y-auto text-body bg-white text-slate-900 font-sans';

  return (
    <div className={layout === 'page' ? 'space-y-4' : 'flex flex-col min-h-0 flex-1'}>
      {/* Options Toolbar */}
      <div className={toolbarClasses}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {!lockCustomer && (
              <div className="flex items-center gap-2 shrink-0">
                <label htmlFor="statement-customer-select" className="shrink-0 whitespace-nowrap font-semibold text-slate-700 dark:text-slate-300 text-xs">
                  Customer:
                </label>
                {/* Fixed-width wrapper: .app-input width:100% (unlayered) would otherwise override width utilities */}
                <div className="w-[230px] shrink-0">
                  <select
                    id="statement-customer-select"
                    value={selectedCustId}
                    onChange={e => {
                      setSelectedCustId(e.target.value);
                      setStatementType('individual');
                      setSelectedBranchId('');
                      setDrill(null);
                    }}
                    className="app-input"
                  >
                    {customerList.map(c => (
                      <option key={c.id} value={String(c.id)}>
                        {c.companyName || c.name} (Due: {formatCurrency(c.balance, (c as any).currencyCode || currency)})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div className="flex items-center gap-2 shrink-0">
              <label htmlFor="statement-period-start" className="shrink-0 font-semibold text-slate-700 dark:text-slate-300 text-xs">
                Period:
              </label>
              <div className="w-[8.5rem] shrink-0">
                <input
                  id="statement-period-start"
                  type="date"
                  value={periodStart}
                  onChange={e => setPeriodStart(e.target.value)}
                  className="app-input app-input-mono h-8"
                />
              </div>
              <span className="shrink-0 text-slate-400">to</span>
              <div className="w-[8.5rem] shrink-0">
                <input
                  id="statement-date-input"
                  type="date"
                  value={periodEnd}
                  onChange={e => setPeriodEnd(e.target.value)}
                  className="app-input app-input-mono h-8"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={!hasNumericCustomer || loadingStatement}
              loading={loadingStatement}
              icon={<RefreshCw className="w-3.5 h-3.5" />}
              onClick={() => void loadStatement({ saveSnapshot: false })}
            >
              Refresh
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={!hasNumericCustomer || archiving}
              loading={archiving}
              loadingLabel="Archiving…"
              icon={<Archive className="w-3.5 h-3.5" />}
              onClick={() => void handleArchiveSnapshot()}
            >
              Archive Snapshot
            </Button>
            {canSendStatements && (
              <Button
                variant="secondary"
                size="sm"
                disabled={!customer}
                icon={<Send className="w-3.5 h-3.5" strokeWidth={1.75} />}
                onClick={() => void handleOpenSend()}
              >
                Send
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              disabled={!customer}
              icon={<Printer className="w-3.5 h-3.5" strokeWidth={1.75} />}
              onClick={handlePrint}
            >
              Print Statement
            </Button>
          </div>
        </div>

        {/* Statement Type & Billing Account Controls */}
        {hasBranches && (
          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-200/80 dark:border-white/[0.06]">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="shrink-0 whitespace-nowrap text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mr-1">
                Statement Type:
              </span>
              <button
                type="button"
                onClick={() => setStatementType('individual')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                  statementType === 'individual'
                    ? 'bg-brand-600 text-white shadow-xs'
                    : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100 dark:bg-slate-800 dark:text-slate-300 dark:border-white/10'
                }`}
              >
                <GitBranch className="h-3 w-3" />
                Individual Account Statement
              </button>
              <button
                type="button"
                onClick={() => setStatementType('consolidated')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                  statementType === 'consolidated'
                    ? 'bg-brand-600 text-white shadow-xs'
                    : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100 dark:bg-slate-800 dark:text-slate-300 dark:border-white/10'
                }`}
              >
                <Layers className="h-3 w-3" />
                Consolidated Institution Statement
              </button>
            </div>

            {statementType === 'individual' && (
              <div className="flex items-center gap-2 shrink-0">
                <label htmlFor="statement-branch-select" className="shrink-0 whitespace-nowrap text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Billing Account:
                </label>
                <div className="w-[210px] shrink-0">
                  <select
                    id="statement-branch-select"
                    value={selectedBranchId}
                    onChange={e => setSelectedBranchId(e.target.value)}
                    className="app-input"
                  >
                    <option value="">Head Office (Main Account Only)</option>
                    {branches.map(b => (
                      <option key={b.id} value={String(b.id)}>
                        {b.branchName}{b.branchCode ? ` (${b.branchCode})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <StatusBadge tone={isConsolidated ? 'info' : selectedBranchId ? 'warning' : 'neutral'}>
              {isConsolidated ? 'Scope: Consolidated Institution (All Accounts)' : `Scope: ${scopeLabel}`}
            </StatusBadge>
          </div>
        )}
      </div>

      {/* Printable Statement Body */}
      <div className={bodyPadding}>
        {!customer ? (
          <EmptyState
            title="No customers available"
            description="Create a customer account before generating a billing statement."
            icon={<FileText className="w-5 h-5" strokeWidth={1.75} />}
          />
        ) : loadingStatement && !liveStatement && displayTxns.length === 0 ? (
          <LoadingState label="Generating customer statement…" rows={4} />
        ) : (
          <>
            {statementError && (
              <InlineAlert tone="warning" onDismiss={() => setStatementError(null)}>
                Showing cached invoice view ({statementError}).
              </InlineAlert>
            )}

            {/* Statement Header */}
            <div className="flex flex-wrap justify-between items-start gap-3 border-b pb-4">
              <div className="min-w-0">
                <h2 className="text-xl font-black uppercase text-slate-900 tracking-tight">
                  {companyProfile.legalName}
                </h2>
                <div className="text-slate-600 text-2xs leading-relaxed mt-1">
                  {companyProfile.address} · {companyProfile.cityStateZip}
                  <br />
                  Phone: {companyProfile.phone} · EIN: {companyProfile.ein}
                </div>
              </div>

              <div className="text-left min-[480px]:text-right">
                <div className="text-2xl font-black text-brand-800 tracking-wider">
                  {isConsolidated ? 'CONSOLIDATED STATEMENT' : 'STATEMENT'}
                </div>
                <div className="text-xs font-bold text-brand-700 mt-0.5">
                  {scopeLabel}
                </div>
                <div className="font-mono text-body font-bold text-slate-700 mt-1">
                  Period: {periodStart} → {asOf}
                </div>
              </div>
            </div>

            {/* Recipient Box */}
            <div className="p-4 rounded-lg bg-slate-50 border grid grid-cols-1 min-[480px]:grid-cols-2 gap-4">
              <div>
                <span className="text-2xs uppercase font-bold text-slate-400">
                  {isConsolidated ? 'Institution:' : 'Billing Account:'}
                </span>
                <div className="font-bold text-body text-slate-900 mt-0.5">
                  {customer.companyName || customer.name}
                  {hasBranches && !isConsolidated && (
                    <span className="ml-1.5 text-xs font-semibold text-brand-700">— {scopeLabel}</span>
                  )}
                </div>
                {(liveStatement?.billingAddress || customer.billingAddress) && (
                  <div className="text-slate-600">{liveStatement?.billingAddress || customer.billingAddress}</div>
                )}
                {(liveStatement?.customerPhone || customer.phone) && (
                  <div className="text-slate-600">{liveStatement?.customerPhone || customer.phone}</div>
                )}
                {(liveStatement?.customerEmail || customer.email) && (
                  <div className="text-slate-600 text-2xs">{liveStatement?.customerEmail || customer.email}</div>
                )}
                {isConsolidated && (
                  <div className="mt-1 text-2xs font-semibold text-brand-700">
                    Reporting view across Head Office and {branches.length} branch account{branches.length === 1 ? '' : 's'}
                  </div>
                )}
              </div>

              <div className="font-mono text-left min-[480px]:text-right space-y-1">
                <div>
                  <span className="text-slate-500 font-sans text-2xs">Payment Terms: </span>
                  <span className="font-semibold">{customer.terms || 'Net 30'}</span>
                </div>
                <div>
                  <span className="text-slate-500 font-sans text-2xs">Opening Balance: </span>
                  <span className="font-semibold">{formatCurrency(opening, activeCurrency)}</span>
                </div>
                {isConsolidated && liveStatement?.headOfficeBalance !== undefined && (
                  <div>
                    <span className="text-slate-500 font-sans text-2xs">Head Office Balance: </span>
                    <span className="font-semibold text-slate-800">{formatCurrency(num(liveStatement.headOfficeBalance), activeCurrency)}</span>
                  </div>
                )}
                <div>
                  <span className="text-slate-500 font-sans text-2xs">
                    {isConsolidated ? 'Total Institution Balance Due: ' : 'Account Balance Due: '}
                  </span>
                  <span className="font-black text-blue-700 text-body">{formatCurrency(closing, activeCurrency)}</span>
                </div>
              </div>
            </div>

            {/* Consolidated Per-Account Subtotals */}
            {isConsolidated && accountBreakdowns.length > 0 && (
              <div>
                <h3 className="font-bold text-body uppercase tracking-wider mb-2 text-slate-800">
                  Billing Account Breakdown
                </h3>
                <DataTableShell className="rounded-lg border border-slate-300">
                  <table className="w-full text-left">
                    <thead className="bg-slate-100 font-bold text-2xs uppercase text-slate-700 border-b border-slate-300">
                      <tr>
                        <th className="p-2 border-r">BILLING ACCOUNT</th>
                        <th className="p-2 text-right border-r">OPENING</th>
                        <th className="p-2 text-right border-r">CHARGES</th>
                        <th className="p-2 text-right border-r">PAYMENTS &amp; CREDITS</th>
                        <th className="p-2 text-right">OUTSTANDING BALANCE</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 font-mono text-body">
                      {accountBreakdowns.map((acct: any) => (
                        <tr key={acct.accountKey || acct.accountLabel}>
                          <td className="p-2 border-r font-sans font-semibold text-slate-800">
                            {acct.accountLabel}
                            {acct.branchCode ? ` (${acct.branchCode})` : ''}
                          </td>
                          <td className="p-2 text-right border-r">{formatCurrency(num(acct.openingBalance), activeCurrency)}</td>
                          <td className="p-2 text-right border-r">{formatCurrency(num(acct.totalInvoiced), activeCurrency)}</td>
                          <td className="p-2 text-right border-r text-emerald-700">
                            -{formatCurrency(num(acct.totalPaid) + num(acct.totalCredits), activeCurrency)}
                          </td>
                          <td className="p-2 text-right font-bold">{formatCurrency(num(acct.closingBalance), activeCurrency)}</td>
                        </tr>
                      ))}
                      <tr className="bg-slate-100 font-bold">
                        <td className="p-2 border-r font-sans text-slate-900">Institution Total</td>
                        <td className="p-2 text-right border-r">{formatCurrency(opening, activeCurrency)}</td>
                        <td className="p-2 text-right border-r">{formatCurrency(totalInvoiced, activeCurrency)}</td>
                        <td className="p-2 text-right border-r text-emerald-700">-{formatCurrency(totalCreditsAndPmts, activeCurrency)}</td>
                        <td className="p-2 text-right font-black text-blue-700">{formatCurrency(closing, activeCurrency)}</td>
                      </tr>
                    </tbody>
                  </table>
                </DataTableShell>
              </div>
            )}

            {/* Activity Table */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="font-bold text-body uppercase tracking-wider text-slate-800">
                  Transaction Activity
                </h3>
                {loadingStatement && (
                  <span className="text-2xs text-slate-500 no-print">Refreshing…</span>
                )}
              </div>
              <DataTableShell className="rounded-lg border border-slate-300">
                <table className="w-full text-left">
                  <thead className="bg-slate-100 font-bold text-2xs uppercase text-slate-700 border-b border-slate-300">
                    <tr>
                      <th className="p-2 border-r">DATE</th>
                      {isConsolidated && <th className="p-2 border-r">BILLING ACCOUNT</th>}
                      <th className="p-2 border-r">REFERENCE #</th>
                      <th className="p-2 border-r">DESCRIPTION</th>
                      <th className="p-2 text-right border-r">CHARGES</th>
                      <th className="p-2 text-right border-r">PAYMENTS / CREDITS</th>
                      <th className="p-2 text-right">RUNNING BALANCE</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 font-mono text-body">
                    <tr className="bg-slate-50">
                      <td className="p-2 border-r">{periodStart}</td>
                      {isConsolidated && <td className="p-2 border-r font-sans text-slate-500">All Accounts</td>}
                      <td className="p-2 border-r font-bold">—</td>
                      <td className="p-2 border-r font-sans">Opening balance</td>
                      <td className="p-2 text-right border-r">—</td>
                      <td className="p-2 text-right border-r">—</td>
                      <td className="p-2 text-right font-black">{formatCurrency(opening, activeCurrency)}</td>
                    </tr>
                    {displayTxns.length === 0 ? (
                      <tr>
                        <td colSpan={isConsolidated ? 7 : 6} className="p-4 text-center text-slate-400 font-sans">
                          No transactions in this period for {scopeLabel}.
                        </td>
                      </tr>
                    ) : (
                      displayTxns.map((t, idx) => (
                        <tr key={`${t.ref}-${idx}`}>
                          <td className="p-2 border-r whitespace-nowrap">{t.date}</td>
                          {isConsolidated && (
                            <td className="p-2 border-r font-sans text-2xs font-semibold text-slate-700 whitespace-nowrap">
                              {t.accountLabel || 'Head Office'}
                            </td>
                          )}
                          <td className="p-2 border-r font-bold whitespace-nowrap">
                            {t.ref ? (
                              <RecordNumberLink
                                number={t.ref}
                                showIcon
                                title={`Open & highlight ${t.ref}`}
                                onClick={() => {
                                  onNavigateRecord?.();
                                  navigateByRecordReference({
                                    number: t.ref,
                                    recordId: t.recordId ?? null,
                                    recordType: t.recordType || t.type,
                                    setCurrentView,
                                  });
                                }}
                              />
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="p-2 border-r font-sans max-w-[260px]">
                            <div className="truncate">{t.desc}</div>
                            {t.isCrossBranch && t.payerBranchLabel && t.targetBranchLabel && (
                              <div className="text-[10px] text-amber-700">
                                Paid by {t.payerBranchLabel} → Settled {t.targetBranchLabel}
                                {t.confirmedByUsername ? ` (${t.confirmedByUsername})` : ''}
                              </div>
                            )}
                          </td>
                          <td className="p-2 text-right border-r font-bold">
                            {t.debit > 0 ? formatCurrency(t.debit, activeCurrency) : '—'}
                          </td>
                          <td className="p-2 text-right border-r text-emerald-700">
                            {t.credit > 0 ? `-${formatCurrency(t.credit, activeCurrency)}` : '—'}
                          </td>
                          <td className="p-2 text-right font-black text-slate-900">
                            {formatCurrency(t.runningBalance, activeCurrency)}
                          </td>
                        </tr>
                      ))
                    )}
                    <tr className="bg-slate-50">
                      <td className="p-2 border-r">{asOf}</td>
                      {isConsolidated && <td className="p-2 border-r font-sans text-slate-500">All Accounts</td>}
                      <td className="p-2 border-r font-bold">—</td>
                      <td className="p-2 border-r font-sans">Closing balance</td>
                      <td className="p-2 text-right border-r font-semibold">{formatCurrency(totalInvoiced, activeCurrency)}</td>
                      <td className="p-2 text-right border-r font-semibold text-emerald-700">-{formatCurrency(totalCreditsAndPmts, activeCurrency)}</td>
                      <td className="p-2 text-right font-black">{formatCurrency(closing, activeCurrency)}</td>
                    </tr>
                  </tbody>
                </table>
              </DataTableShell>
            </div>

            {/* Aging Summary Buckets */}
            <div className="border border-slate-300 rounded overflow-hidden">
              <div className="bg-slate-100 p-2 font-bold text-2xs uppercase text-slate-700">
                Aging Analysis ({scopeLabel})
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-300 text-center font-mono tabular-nums p-3">
                {([
                  ['current', 'Current'],
                  ['d1_30', '1 - 30 Days'],
                  ['d31_60', '31 - 60 Days'],
                  ['d61_90', '61 - 90 Days'],
                  ['d90plus', '90+ Days'],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setDrill(drill === key ? null : key)}
                    className={`py-1 sm:py-0 ${drill === key ? 'text-brand-700' : ''}`}
                  >
                    <span className="text-2xs font-sans text-slate-600">{label}</span>
                    <div className="font-bold mt-1">{formatCurrency(agingMap[key].amount, activeCurrency)}</div>
                  </button>
                ))}
              </div>
              {drill && agingMap[drill].invoices.length > 0 && (
                <div className="border-t border-slate-300 p-2 no-print">
                  <div className="text-2xs font-bold uppercase text-slate-500 mb-1">Open Invoices ({drill})</div>
                  <table className="w-full text-body font-mono">
                    <thead>
                      <tr className="text-2xs text-slate-500">
                        <th className="text-left">Invoice</th>
                        <th className="text-left">Due</th>
                        <th className="text-right">Outstanding</th>
                        <th className="text-right">Days</th>
                      </tr>
                    </thead>
                    <tbody>
                      {agingMap[drill].invoices.map(iv => (
                        <tr key={iv.ref}>
                          <td className="text-left">{iv.ref}</td>
                          <td className="text-left">{iv.due}</td>
                          <td className="text-right">{formatCurrency(iv.outstanding, activeCurrency)}</td>
                          <td className="text-right">{iv.days}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="border-t border-slate-300 p-2 text-right font-bold text-body">
                Total Receivables: {formatCurrency(agingTotal, activeCurrency)}
              </div>
            </div>

            {/* Remittance Tear-off Slip */}
            <div className="border-t-2 border-dashed border-slate-400 pt-4 space-y-2">
              <div className="text-2xs uppercase font-bold text-slate-600">
                Please Detach and Return With Your Remittance
              </div>
              <div className="flex flex-wrap justify-between items-center gap-2 text-body font-mono">
                <div>
                  Account:{' '}
                  <strong>
                    {customer.companyName || customer.name}
                    {hasBranches && !isConsolidated ? ` — ${scopeLabel}` : ''}
                  </strong>
                </div>
                <div className="text-right">
                  Amount Enclosed: {activeCurrencySymbol}___________________
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Archived Statement History */}
      {showHistory && customer && (
        <div className={`${layout === 'page' ? 'surface p-4' : 'px-4 min-[600px]:px-6 py-4 border-t border-slate-200 dark:border-white/[0.07] bg-slate-50/70 dark:bg-slate-900/50'} space-y-2.5 no-print`}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
              <History className="h-3.5 w-3.5 text-brand-600 dark:text-brand-400" />
              <span>Statement History</span>
            </div>
            <span className="text-2xs font-mono text-slate-500">{history.length} Saved</span>
          </div>
          {history.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 dark:border-white/10 p-4 text-center text-xs text-slate-500 dark:text-slate-400">
              No archived statements yet for this customer. Click <strong>Archive Snapshot</strong> or <strong>Send</strong> to save one.
            </div>
          ) : (
            <div className="surface overflow-hidden">
              <div className="overflow-x-auto">
                <table className="data-table data-table-compact">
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
                  {history.map(s => {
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
                          {formatCurrency(s.closingBalance, activeCurrency)}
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
                            onClick={() => {
                              setPeriodStart(s.periodStart);
                              setPeriodEnd(s.periodEnd);
                              setStatementType(s.statementScope === 'consolidated' ? 'consolidated' : 'individual');
                              setSelectedBranchId(s.branchId != null ? String(s.branchId) : '');
                            }}
                          >
                            Load
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </div>
          )}
        </div>
      )}

      <SendDocumentModal
        open={Boolean(sendStatementDoc)}
        onClose={() => setSendStatementDoc(null)}
        document={sendStatementDoc}
      />
    </div>
  );
};
