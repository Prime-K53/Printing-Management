import React, { useEffect, useMemo, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import {
  FileText,
  Printer,
  Send,
  GitBranch,
  Layers,
} from 'lucide-react';
import { Button, DataTableShell, EmptyState, ModalHeader, ModalShell, StatusBadge } from '../common/ui';
import { SendDocumentModal, type SendDocumentPayload } from './SendDocumentModal';
import { generatePdfFileFromPrimeDoc } from '../../services/whatsappDelivery';
import { commercialApi } from '../../services/commercialApi';
import { customerBranchApi, type CustomerBranch } from '../../services/v2Api';

interface CustomerStatementModalProps {
  isOpen?: boolean;
  onClose?: () => void;
}

export const CustomerStatementModal: React.FC<CustomerStatementModalProps> = (props) => {
  const { isStatementOpen, setIsStatementOpen, customers, invoices, companyProfile, openPrimePreview } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const currencySymbol = getCurrencySymbol(currency);
  const isOpen = props.isOpen !== undefined ? props.isOpen : isStatementOpen;
  const onClose = props.onClose || (() => setIsStatementOpen(false));

  const [selectedCustId, setSelectedCustId] = useState<string>(customers[0]?.id || '');
  const today = new Date().toISOString().split('T')[0];
  const [statementDate, setStatementDate] = useState(today);
  const [periodStart, setPeriodStart] = useState(`${today.slice(0, 7)}-01`);
  const [periodEnd, setPeriodEnd] = useState(today);
  const [statementType, setStatementType] = useState<'individual' | 'consolidated'>('individual');
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  const [branches, setBranches] = useState<CustomerBranch[]>([]);
  const [liveStatement, setLiveStatement] = useState<any | null>(null);
  const [loadingStatement, setLoadingStatement] = useState(false);
  const [statementError, setStatementError] = useState<string | null>(null);
  const [drill, setDrill] = useState<string | null>(null);
  const [sendStatementDoc, setSendStatementDoc] = useState<SendDocumentPayload | null>(null);

  useEffect(() => {
    if (!selectedCustId && customers[0]?.id) {
      setSelectedCustId(customers[0].id);
    }
  }, [customers, selectedCustId]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const customer = customers.find(c => c.id === selectedCustId) || customers[0];
  const numericCustomerId = customer ? Number(customer.id) : NaN;
  const hasNumericCustomer = Number.isInteger(numericCustomerId) && numericCustomerId > 0;

  useEffect(() => {
    if (!isOpen || !hasNumericCustomer) {
      setBranches([]);
      setSelectedBranchId('');
      return;
    }
    let cancelled = false;
    customerBranchApi
      .list(numericCustomerId, false)
      .then(res => {
        if (cancelled) return;
        setBranches(res?.branches || []);
      })
      .catch(() => {
        if (!cancelled) setBranches([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, hasNumericCustomer, numericCustomerId]);

  useEffect(() => {
    if (!isOpen || !hasNumericCustomer) {
      setLiveStatement(null);
      setStatementError(null);
      return;
    }
    let cancelled = false;
    setLoadingStatement(true);
    setStatementError(null);
    const branchNum =
      statementType === 'consolidated' || !selectedBranchId
        ? null
        : Number(selectedBranchId);
    const scope =
      statementType === 'consolidated'
        ? 'consolidated'
        : branches.length > 0
          ? (branchNum != null ? 'branch' : 'head_office')
          : 'individual';

    commercialApi
      .getCustomerStatement(numericCustomerId, {
        periodStart,
        periodEnd: periodEnd || statementDate,
        statementType,
        scope,
        branchId: branchNum,
        saveSnapshot: false,
      })
      .then(stmt => {
        if (cancelled) return;
        setLiveStatement(stmt);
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
  }, [isOpen, hasNumericCustomer, numericCustomerId, periodStart, periodEnd, statementDate, statementType, selectedBranchId, branches.length]);

  const activeCurrency = liveStatement?.currencyCode || currency;
  const activeCurrencySymbol = getCurrencySymbol(activeCurrency);
  const asOf = periodEnd || statementDate;
  const num = (v: any) => (typeof v === 'number' ? v : Number(v) || 0);
  const dayDiff = (due: string) =>
    Math.floor((new Date(`${asOf}T00:00:00`).getTime() - new Date(`${due}T00:00:00`).getTime()) / 86400000);

  const fallbackModel = useMemo(() => {
    const customerInvoices = invoices.filter(
      i => i.customerId === customer?.id && String((i as any).status) !== 'voided'
    );
    const opening = invoices
      .filter(i => i.customerId === customer?.id && i.date < periodStart)
      .reduce((s, i) => s + num(i.total), 0);
    const txns: Array<{
      date: string;
      ref: string;
      desc: string;
      debit: number;
      credit: number;
      runningBalance: number;
      accountLabel?: string;
    }> = [];
    invoices
      .filter(i => i.customerId === customer?.id && i.date >= periodStart && i.date <= asOf)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      .forEach(i =>
        txns.push({
          date: i.date,
          ref: i.invoiceNumber,
          desc: 'Invoice',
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
      string,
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
      const key = days <= 0 ? 'current' : days <= 30 ? 'd1_30' : days <= 60 ? 'd31_60' : days <= 90 ? 'd61_90' : 'd90plus';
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

  if (!isOpen) return null;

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
    debit: number;
    credit: number;
    runningBalance: number;
    accountLabel?: string;
    isCrossBranch?: boolean;
    payerBranchLabel?: string | null;
    targetBranchLabel?: string | null;
  }> = liveStatement
    ? (liveStatement.lines || []).map((l: any) => ({
        date: l.date,
        ref: l.number,
        desc: l.description || l.type || 'Transaction',
        debit: num(l.charge),
        credit: num(l.credit),
        runningBalance: num(l.runningBalance),
        accountLabel: l.accountLabel || l.branchName || 'Head Office',
        isCrossBranch: Boolean(l.isCrossBranch),
        payerBranchLabel: l.payerBranchLabel || null,
        targetBranchLabel: l.targetBranchLabel || null,
      }))
    : fallbackModel.txns;

  const agingMap: Record<
    string,
    { amount: number; invoices: Array<{ ref: string; due: string; outstanding: number; days: number }> }
  > = liveStatement?.aging
    ? {
        current: { amount: num(liveStatement.aging.current), invoices: [] },
        d1_30: { amount: num(liveStatement.aging.days1To30), invoices: [] },
        d31_60: { amount: num(liveStatement.aging.days31To60), invoices: [] },
        d61_90: { amount: num(liveStatement.aging.days61To90), invoices: [] },
        d90plus: { amount: num(liveStatement.aging.daysOver90), invoices: [] },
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
      departmentName: (customer as any)?.departmentName || ((customer as any)?.accountRole === 'department' ? customer?.companyName : undefined),
      departmentCode: (customer as any)?.departmentCode || undefined,
      parentSchoolName: (customer as any)?.parentSchoolName || undefined,
      accountNumber: customer?.id,
      address: liveStatement?.billingAddress || customer?.billingAddress || '',
      phone: liveStatement?.customerPhone || customer?.phone || '',
      email: liveStatement?.customerEmail || customer?.email || '',
      statementType: isConsolidated ? ('consolidated' as const) : ('individual' as const),
      statementScope: liveStatement?.scope || (isConsolidated ? 'consolidated' : hasBranches ? (selectedBranchId ? 'branch' : 'head_office') : 'individual'),
      accountLabel: scopeLabel,
      headOfficeBalance: liveStatement?.headOfficeBalance,
      accounts: accountBreakdowns.length > 0 ? accountBreakdowns : undefined,
      branchLabel: isConsolidated ? 'Consolidated Institution' : hasBranches ? scopeLabel : undefined,
      branchName: !isConsolidated && selectedBranchObj ? selectedBranchObj.branchName : liveStatement?.branchName || undefined,
      branchAccountCode: !isConsolidated && selectedBranchObj ? selectedBranchObj.branchCode || undefined : liveStatement?.branchCode || undefined,
      branchAddress: !isConsolidated && selectedBranchObj ? selectedBranchObj.address || undefined : liveStatement?.branchAddress || undefined,
      branchPhone: !isConsolidated && selectedBranchObj ? selectedBranchObj.phone || undefined : liveStatement?.branchPhone || undefined,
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
        accountLabel: t.accountLabel,
        payerBranchLabel: t.payerBranchLabel,
        targetBranchLabel: t.targetBranchLabel,
        isCrossBranch: t.isCrossBranch,
      })),
    };
  };

  return (
    <ModalShell open={isOpen} onClose={onClose} titleId="customer-statement-title" size="3xl">
      <ModalHeader
        title="Customer Billing Statement"
        subtitle="Independent billing-account statements & optional consolidated institution reporting"
        icon={<FileText className="w-5 h-5" strokeWidth={1.75} />}
        tone="brand"
        titleId="customer-statement-title"
        onClose={onClose}
      />

      {/* Options Toolbar (no-print) */}
      <div className="px-4 min-[600px]:px-5 py-3 bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-white/[0.07] space-y-2.5 text-body no-print">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 w-full min-[768px]:w-auto">
            <div className="flex flex-wrap items-center gap-2 w-full min-[480px]:w-auto">
              <label htmlFor="statement-customer-select" className="font-semibold text-slate-700 dark:text-slate-300 text-xs">
                Customer:
              </label>
              <select
                id="statement-customer-select"
                value={selectedCustId}
                onChange={e => {
                  setSelectedCustId(e.target.value);
                  setStatementType('individual');
                  setSelectedBranchId('');
                }}
                className="app-input w-full min-[480px]:w-auto min-[480px]:min-w-[220px]"
              >
                {customers.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.companyName} (Due: {formatCurrency(c.balance, currency)})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full min-[480px]:w-auto">
              <label htmlFor="statement-period-start" className="font-semibold text-slate-700 dark:text-slate-300 text-xs">
                Period:
              </label>
              <input
                id="statement-period-start"
                type="date"
                value={periodStart}
                onChange={e => setPeriodStart(e.target.value)}
                className="app-input app-input-mono w-full min-[480px]:w-auto"
              />
              <span className="text-slate-400">to</span>
              <input
                id="statement-date-input"
                type="date"
                value={periodEnd}
                onChange={e => {
                  setPeriodEnd(e.target.value);
                  setStatementDate(e.target.value);
                }}
                className="app-input app-input-mono w-full min-[480px]:w-auto"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={!customer}
              icon={<Send className="w-3.5 h-3.5" strokeWidth={1.75} />}
              onClick={() => {
                if (!customer) return;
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
                  sourceModule: 'customer_statement_modal',
                  recipientName: customer.companyName || customer.name || undefined,
                  recipientEmail: customer.email || undefined,
                  recipientPhone: liveStatement?.customerPhone || customer.phone || undefined,
                  amountLabel: formatCurrency(closing, activeCurrency),
                  dateLabel: `${periodStart} to ${asOf}`,
                  summaryText: `Scope: ${scopeLabel}\nClosing Balance: ${formatCurrency(closing, activeCurrency)}`,
                  resolvePdfFile: async () =>
                    generatePdfFileFromPrimeDoc({
                      type: 'ACCOUNT_STATEMENT',
                      fileName: `statement-${customer.id}-${isConsolidated ? 'consolidated' : selectedBranchObj?.branchCode || 'ho'}-${asOf}.pdf`,
                      companyName: companyProfile.name,
                      data: pdfData as any,
                    }),
                });
              }}
            >
              Send
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!customer}
              icon={<Printer className="w-3.5 h-3.5" strokeWidth={1.75} />}
              onClick={() => {
                const pdfData = buildPdfPayload();
                openPrimePreview(
                  'ACCOUNT_STATEMENT',
                  pdfData,
                  `${isConsolidated ? 'Consolidated Statement' : `Statement (${scopeLabel})`} — ${customer?.companyName || ''}`
                );
              }}
            >
              Print Statement
            </Button>
          </div>
        </div>

        {/* Statement Type & Billing Account Controls */}
        {hasBranches && (
          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-200/80 dark:border-white/[0.06]">
            <div className="flex items-center gap-1.5">
              <span className="text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mr-1">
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
              <div className="flex items-center gap-2">
                <label htmlFor="statement-branch-select" className="text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Billing Account:
                </label>
                <select
                  id="statement-branch-select"
                  value={selectedBranchId}
                  onChange={e => setSelectedBranchId(e.target.value)}
                  className="app-input min-w-[200px]"
                >
                  <option value="">Head Office (Main Account Only)</option>
                  {branches.map(b => (
                    <option key={b.id} value={String(b.id)}>
                      {b.branchName}{b.branchCode ? ` (${b.branchCode})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <StatusBadge tone={isConsolidated ? 'info' : selectedBranchId ? 'warning' : 'neutral'}>
              {isConsolidated ? 'Scope: Consolidated Institution (All Accounts)' : `Scope: ${scopeLabel}`}
            </StatusBadge>
          </div>
        )}
      </div>

      {/* Printable Document Body */}
      <div className="p-4 min-[600px]:p-8 space-y-6 overflow-y-auto text-body bg-white text-slate-900 font-sans">
        {!customer ? (
          <EmptyState
            title="No customers available"
            description="Create a customer account before generating a billing statement."
            icon={<FileText className="w-5 h-5" strokeWidth={1.75} />}
          />
        ) : (
          <>
          {statementError && (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 no-print">
              Showing cached invoice view ({statementError}).
            </div>
          )}

          {/* Statement Header */}
          <div className="flex flex-wrap justify-between items-start gap-3 border-b pb-4">
            <div className="min-w-0">
              <h1 className="text-xl font-black uppercase text-slate-900 tracking-tight">
                {companyProfile.legalName}
              </h1>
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
              {isConsolidated && (
                <div className="mt-1 text-2xs font-semibold text-brand-700">
                  Reporting view across Head Office and {branches.length} branch account{branches.length === 1 ? '' : 's'}
                </div>
              )}
            </div>

            <div className="font-mono text-left min-[480px]:text-right space-y-1">
              <div>
                <span className="text-slate-500 font-sans text-2xs">Payment Terms: </span>
                <span className="font-semibold">{customer.terms}</span>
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
                      <td className="p-2 border-r font-bold text-blue-700 whitespace-nowrap">{t.ref}</td>
                      <td className="p-2 border-r font-sans max-w-[240px]">
                        <div className="truncate">{t.desc}</div>
                        {t.isCrossBranch && t.payerBranchLabel && t.targetBranchLabel && (
                          <div className="text-[10px] text-amber-700">
                            Paid by {t.payerBranchLabel} → Settled {t.targetBranchLabel}
                          </div>
                        )}
                      </td>
                      <td className="p-2 text-right border-r font-bold">{t.debit > 0 ? formatCurrency(t.debit, activeCurrency) : '—'}</td>
                      <td className="p-2 text-right border-r text-emerald-700">{t.credit > 0 ? `-${formatCurrency(t.credit, activeCurrency)}` : '—'}</td>
                      <td className="p-2 text-right font-black text-slate-900">{formatCurrency(t.runningBalance, activeCurrency)}</td>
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
                <div className="text-2xs font-bold uppercase text-slate-500 mb-1">Invoices in {drill}</div>
                <table className="w-full text-body font-mono">
                  <thead><tr className="text-2xs text-slate-500"><th className="text-left">Invoice</th><th className="text-left">Due</th><th className="text-right">Outstanding</th><th className="text-right">Days</th></tr></thead>
                  <tbody>
                    {agingMap[drill].invoices.map(iv => (
                      <tr key={iv.ref}><td className="text-left">{iv.ref}</td><td className="text-left">{iv.due}</td><td className="text-right">{formatCurrency(iv.outstanding, activeCurrency)}</td><td className="text-right">{iv.days}</td></tr>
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
                Account: <strong>{customer.companyName || customer.name}{hasBranches && !isConsolidated ? ` — ${scopeLabel}` : ''}</strong>
              </div>
              <div className="text-right">
                Amount Enclosed: {activeCurrencySymbol}___________________
              </div>
            </div>
          </div>
          </>
        )}
      </div>
      <SendDocumentModal
        open={Boolean(sendStatementDoc)}
        onClose={() => setSendStatementDoc(null)}
        document={sendStatementDoc}
      />
    </ModalShell>
  );
};

