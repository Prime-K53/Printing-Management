import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Ban,
  BookOpen,
  Building2,
  CreditCard,
  Download,
  ExternalLink,
  FileText,
  Landmark,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Wallet,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { ACCOUNTING_UPDATED_EVENT, accountingApi, ApiAccount } from '../../services/accountingApi';
import {
  ApiBankAccount,
  ApiBankTransaction,
  ApiBill,
  commercialApi,
} from '../../services/commercialApi';
import { openBillRecord, openJournalRecord, openViewTabTarget } from '../../services/recordNavigation';
import { formatCurrency } from '../../utils/currency';
import { downloadSafeCsv } from '../../utils/csv';
import { appDialog } from '../../design-system';
import {
  TransactionDetailDrawer,
  type DetailSection,
} from '../../transaction-interaction';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import {
  Button,
  CompactStatusPill,
  CompactTransactionCard,
  CompactTxnMeta,
  EmptyState,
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
  Panel,
  StatusBadge,
  Tabs,
  formatCompactTxnDate,
  type CompactStatusTone,
  type Tone,
} from '../common/ui';
import { FinancialAccountSelector } from '../common/FinancialAccountSelector';

type ExpenseSourceTab = 'all' | 'direct' | 'bills' | 'claims';
type DatePreset = 'all' | 'this_month' | 'last_30' | 'this_year';
type DirectExpenseType = 'Debit' | 'Check' | 'Credit Card Charge' | 'Fee';

interface SplitLine {
  id: string;
  accountId: string;
  amount: string;
  memo: string;
}

interface UnifiedExpenseRow {
  uid: string;
  source: 'direct' | 'bill' | 'claim';
  recordId: number;
  date: string;
  refNumber: string;
  txnTypeLabel: string;
  payee: string;
  expenseAccountId: number | null;
  expenseAccountName: string;
  paymentAccountName: string;
  memo: string;
  status: string;
  amount: number;
  balanceDue?: number;
  journalTxnId?: number | null;
  rawDirect?: ApiBankTransaction;
  rawBill?: ApiBill;
  rawClaim?: any;
}

const makeSplitLine = (accountId = ''): SplitLine => ({
  id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
  accountId,
  amount: '',
  memo: '',
});

function statusTone(status: string): Tone {
  const s = (status || '').toLowerCase();
  if (s === 'posted' || s === 'paid' || s === 'reimbursed' || s === 'approved') return 'success';
  if (s === 'open' || s === 'partial' || s === 'submitted') return 'warning';
  if (s === 'voided' || s === 'rejected' || s === 'overdue') return 'danger';
  return 'neutral';
}

function sourceLabel(source: UnifiedExpenseRow['source']): string {
  if (source === 'direct') return 'Direct Expense';
  if (source === 'bill') return 'Vendor Bill';
  return 'Expense Claim';
}

function matchesDatePreset(dateStr: string, preset: DatePreset): boolean {
  if (preset === 'all' || !dateStr) return true;
  const iso = dateStr.slice(0, 10);
  const now = new Date();
  const todayIso = now.toISOString().slice(0, 10);
  if (preset === 'this_month') {
    return iso.slice(0, 7) === todayIso.slice(0, 7);
  }
  if (preset === 'this_year') {
    return iso.slice(0, 4) === todayIso.slice(0, 4);
  }
  if (preset === 'last_30') {
    const cutoff = new Date(now);
    cutoff.setDate(cutoff.getDate() - 30);
    return iso >= cutoff.toISOString().slice(0, 10);
  }
  return true;
}

export const ExpensesView: React.FC = () => {
  const {
    companyProfile,
    vendors,
    setCurrentView,
    setIsEnterBillOpen,
    setIsOcrScannerOpen,
    showTransactionSuccess,
    triggerShortcutNotice,
  } = useAccounting();
  const { activeCompany, hasPermission } = useAuth();
  const { width } = useResponsiveHeader();
  const isCompactCardLayout = width < 1200;
  const currency = companyProfile.currency || 'MWK';

  const canWriteBanking = hasPermission('banking:write');
  const canWriteBills = hasPermission('bills:write');
  const canReadBills = hasPermission('bills:read');
  const canReadBanking = hasPermission('banking:read');

  const initialCache = useMemo(
    () =>
      getViewCache<{
        bankTransactions: ApiBankTransaction[];
        bankAccounts: ApiBankAccount[];
        expenseAccounts: ApiAccount[];
        bills: ApiBill[];
        claims: any[];
      }>('expenses:list', activeCompany?.id),
    [activeCompany?.id]
  );
  const [loading, setLoading] = useState(() => !initialCache);
  const [error, setError] = useState<string | null>(null);
  const [bankTransactions, setBankTransactions] = useState<ApiBankTransaction[]>(
    () => initialCache?.bankTransactions ?? []
  );
  const [bankAccounts, setBankAccounts] = useState<ApiBankAccount[]>(() => initialCache?.bankAccounts ?? []);
  const [expenseAccounts, setExpenseAccounts] = useState<ApiAccount[]>(
    () => initialCache?.expenseAccounts ?? []
  );
  const [bills, setBills] = useState<ApiBill[]>(() => initialCache?.bills ?? []);
  const [claims, setClaims] = useState<any[]>(() => initialCache?.claims ?? []);

  const [sourceTab, setSourceTab] = useState<ExpenseSourceTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [accountFilter, setAccountFilter] = useState<string>('all');
  const [paymentAccountFilter, setPaymentAccountFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [datePreset, setDatePreset] = useState<DatePreset>('all');

  const [selectedDirectTx, setSelectedDirectTx] = useState<ApiBankTransaction | null>(null);
  const [voidingId, setVoidingId] = useState<number | null>(null);

  // Record Direct Expense modal state
  const [isRecordOpen, setIsRecordOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [txnType, setTxnType] = useState<DirectExpenseType>('Debit');
  const [bankGlAccountId, setBankGlAccountId] = useState<string>('');
  const [payee, setPayee] = useState('');
  const [txnDate, setTxnDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [refNumber, setRefNumber] = useState('');
  const [memo, setMemo] = useState('');
  const [lines, setLines] = useState<SplitLine[]>(() => [makeSplitLine()]);

  const loadExpensesData = useCallback(async () => {
    if (!getViewCache('expenses:list', activeCompany?.id)) {
      setLoading(true);
    }
    setError(null);
    try {
      const [txList, bankList, acctList, billList, claimList] = await Promise.all([
        canReadBanking ? commercialApi.listBankTransactions().catch(() => [] as ApiBankTransaction[]) : Promise.resolve([] as ApiBankTransaction[]),
        canReadBanking ? commercialApi.listBankAccounts().catch(() => [] as ApiBankAccount[]) : Promise.resolve([] as ApiBankAccount[]),
        accountingApi.listAccounts(true).catch(() => [] as ApiAccount[]),
        canReadBills ? commercialApi.listBills().catch(() => [] as ApiBill[]) : Promise.resolve([] as ApiBill[]),
        commercialApi.listExpenseClaims().catch(() => [] as any[]),
      ]);
      setBankTransactions(txList);
      setBankAccounts(bankList);
      const expOnly = acctList.filter(a =>
        ['Expense', 'CostOfGoodsSold', 'OtherExpense'].includes(a.account_type)
      );
      setExpenseAccounts(expOnly);
      setBills(billList);
      setClaims(claimList);
      setViewCache(
        'expenses:list',
        {
          bankTransactions: txList,
          bankAccounts: bankList,
          expenseAccounts: expOnly,
          bills: billList,
          claims: claimList,
        },
        activeCompany?.id
      );
      if (expOnly.length > 0) {
        setLines(prev =>
          prev.map((l, idx) => (idx === 0 && !l.accountId ? { ...l, accountId: String(expOnly[0].id) } : l))
        );
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load expenses data');
    } finally {
      setLoading(false);
    }
  }, [canReadBanking, canReadBills, activeCompany?.id]);

  useEffect(() => {
    void loadExpensesData();
  }, [loadExpensesData]);

  useEffect(() => {
    const onUpdated = () => {
      void loadExpensesData();
    };
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, onUpdated);
  }, [loadExpensesData]);

  // Direct expenses from bank_transactions (excluding transfers, deposits, and bill payments already represented by bills)
  const directExpenseTxns = useMemo(
    () =>
      bankTransactions.filter(tx => {
        if (tx.amount >= 0) return false;
        const t = String(tx.type || '').trim();
        return ['Debit', 'Check', 'Credit Card Charge', 'Fee'].includes(t);
      }),
    [bankTransactions]
  );

  const unifiedRows = useMemo<UnifiedExpenseRow[]>(() => {
    const rows: UnifiedExpenseRow[] = [];

    for (const tx of directExpenseTxns) {
      rows.push({
        uid: `direct-${tx.id}`,
        source: 'direct',
        recordId: tx.id,
        date: String(tx.date || '').slice(0, 10),
        refNumber: tx.checkNumber || tx.refNumber || `TX-${tx.id}`,
        txnTypeLabel: tx.type || 'Debit',
        payee: tx.payee || 'Unassigned Payee',
        expenseAccountId: tx.offsetAccountId ?? null,
        expenseAccountName: tx.offsetAccountName || tx.category || 'Uncategorized',
        paymentAccountName: tx.accountName || 'Bank / Cash',
        memo: tx.memo || '',
        status: tx.status || 'posted',
        amount: Math.abs(Number(tx.amount || 0)),
        journalTxnId: tx.journalTxnId ?? null,
        rawDirect: tx,
      });
    }

    for (const b of bills) {
      rows.push({
        uid: `bill-${b.id}`,
        source: 'bill',
        recordId: b.id,
        date: String(b.billDate || '').slice(0, 10),
        refNumber: b.billNumber || `BILL-${b.id}`,
        txnTypeLabel: 'Vendor Bill',
        payee: b.vendorName || 'Supplier',
        expenseAccountId: null,
        expenseAccountName: 'Accounts Payable / Bill Lines',
        paymentAccountName: b.balanceDue > 0 ? 'Accounts Payable (Open)' : 'Paid via Bill Payment',
        memo: b.memo || '',
        status: b.status || 'open',
        amount: Number(b.total || 0),
        balanceDue: Number(b.balanceDue || 0),
        journalTxnId: b.journalTxnId ?? null,
        rawBill: b,
      });
    }

    for (const c of claims) {
      rows.push({
        uid: `claim-${c.id}`,
        source: 'claim',
        recordId: Number(c.id),
        date: String(c.claimDate || c.claim_date || '').slice(0, 10),
        refNumber: c.claimNumber || c.claim_number || `EXP-${c.id}`,
        txnTypeLabel: 'Staff Claim',
        payee: c.claimantName || c.claimant_name || 'Employee',
        expenseAccountId: c.expenseAccountId ?? null,
        expenseAccountName: c.expenseAccountName || c.category || 'General',
        paymentAccountName: c.bankAccountName || (c.status === 'reimbursed' ? 'Reimbursed' : 'Unsettled'),
        memo: c.description || c.notes || '',
        status: c.status || 'draft',
        amount: Number(c.amount ?? 0),
        journalTxnId: c.journalTxnId ?? null,
        rawClaim: c,
      });
    }

    return rows.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.recordId - a.recordId);
  }, [directExpenseTxns, bills, claims]);

  const metrics = useMemo(() => {
    const activeDirect = directExpenseTxns.filter(tx => tx.status !== 'voided');
    const directTotal = activeDirect.reduce((s, tx) => s + Math.abs(Number(tx.amount || 0)), 0);

    const activeBills = bills.filter(b => b.status !== 'voided');
    const billsTotal = activeBills.reduce((s, b) => s + Number(b.total || 0), 0);
    const billsUnpaid = activeBills.reduce((s, b) => s + Number(b.balanceDue || 0), 0);

    const reimbursedClaims = claims.filter(c => c.status === 'reimbursed');
    const reimbursedTotal = reimbursedClaims.reduce((s, c) => s + Number(c.amount || 0), 0);
    const pendingClaimsCount = claims.filter(c => ['submitted', 'approved'].includes(c.status)).length;

    return {
      totalSpend: directTotal + billsTotal + reimbursedTotal,
      directTotal,
      directCount: activeDirect.length,
      billsTotal,
      billsUnpaid,
      billsCount: activeBills.length,
      reimbursedTotal,
      reimbursedCount: reimbursedClaims.length,
      pendingClaimsCount,
    };
  }, [directExpenseTxns, bills, claims]);

  const topCategories = useMemo(() => {
    const map = new Map<string, { name: string; total: number; count: number }>();
    for (const row of unifiedRows) {
      if (['voided', 'rejected'].includes((row.status || '').toLowerCase())) continue;
      if (row.source === 'claim' && row.status !== 'reimbursed') continue;
      const key = row.expenseAccountName || 'Uncategorized';
      const cur = map.get(key) || { name: key, total: 0, count: 0 };
      cur.total += row.amount;
      cur.count += 1;
      map.set(key, cur);
    }
    return Array.from(map.values())
      .sort((a, b) => b.total - a.total)
      .slice(0, 5);
  }, [unifiedRows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return unifiedRows.filter(row => {
      if (sourceTab !== 'all' && row.source !== sourceTab) return false;
      if (accountFilter !== 'all') {
        const matchesName = row.expenseAccountName === accountFilter;
        const matchesId = row.expenseAccountId != null && String(row.expenseAccountId) === accountFilter;
        if (!matchesName && !matchesId) return false;
      }
      if (paymentAccountFilter !== 'all' && row.paymentAccountName !== paymentAccountFilter) return false;
      if (statusFilter !== 'all' && row.status.toLowerCase() !== statusFilter) return false;
      if (!matchesDatePreset(row.date, datePreset)) return false;
      if (!q) return true;
      return (
        row.refNumber.toLowerCase().includes(q) ||
        row.payee.toLowerCase().includes(q) ||
        row.expenseAccountName.toLowerCase().includes(q) ||
        row.paymentAccountName.toLowerCase().includes(q) ||
        row.memo.toLowerCase().includes(q) ||
        row.txnTypeLabel.toLowerCase().includes(q)
      );
    });
  }, [unifiedRows, sourceTab, accountFilter, paymentAccountFilter, statusFilter, datePreset, searchQuery]);

  const uniqueExpenseCategoryNames = useMemo(
    () =>
      Array.from(new Set(unifiedRows.map(r => r.expenseAccountName).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b)
      ),
    [unifiedRows]
  );

  const uniquePaymentAccounts = useMemo(
    () =>
      Array.from(new Set(unifiedRows.map(r => r.paymentAccountName).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b)
      ),
    [unifiedRows]
  );

  const openRecordModal = () => {
    setFormError(null);
    setTxnType('Debit');
    setBankGlAccountId('');
    setPayee('');
    setTxnDate(new Date().toISOString().slice(0, 10));
    setRefNumber('');
    setMemo('');
    setLines([makeSplitLine(expenseAccounts[0] ? String(expenseAccounts[0].id) : '')]);
    setIsRecordOpen(true);
  };

  const handleAddLine = () => {
    setLines(prev => [
      ...prev,
      makeSplitLine(expenseAccounts[0] ? String(expenseAccounts[0].id) : ''),
    ]);
  };

  const handleRemoveLine = (id: string) => {
    setLines(prev => (prev.length <= 1 ? prev : prev.filter(l => l.id !== id)));
  };

  const updateLine = (id: string, patch: Partial<SplitLine>) => {
    setLines(prev => prev.map(l => (l.id === id ? { ...l, ...patch } : l)));
  };

  const splitTotal = useMemo(
    () => lines.reduce((sum, l) => sum + (parseFloat(l.amount) || 0), 0),
    [lines]
  );

  const handleCreateDirectExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!bankGlAccountId) {
      setFormError('Select a bank, cash, or credit card account.');
      return;
    }
    if (!payee.trim()) {
      setFormError('Enter a payee or supplier name.');
      return;
    }
    const parsedLines = lines.map(l => ({
      accountId: Number(l.accountId),
      amount: parseFloat(l.amount),
      memo: l.memo.trim() || memo.trim() || undefined,
    }));
    if (parsedLines.some(l => !l.accountId || !Number.isFinite(l.amount) || l.amount <= 0)) {
      setFormError('Every expense line must have a valid GL account and amount greater than zero.');
      return;
    }

    const matchedVendor = vendors.find(
      v => (v.companyName || '').trim().toLowerCase() === payee.trim().toLowerCase()
    );

    setSubmitting(true);
    try {
      const tx = await commercialApi.recordExpenseOrCheck(
        {
          bankGlAccountId: Number(bankGlAccountId),
          txnDate,
          payee: payee.trim(),
          txnType,
          checkNumber: refNumber.trim() || undefined,
          vendorId: matchedVendor ? Number(matchedVendor.id) : undefined,
          memo: memo.trim() || undefined,
          lines: parsedLines,
        },
        `expense-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      );
      setIsRecordOpen(false);
      await loadExpensesData();
      const paidAccount = bankAccounts.find(b => String(b.glAccountId) === bankGlAccountId);
      triggerShortcutNotice(`Recorded ${txnType} ${tx.refNumber || ''} for ${payee.trim()}`, 'success');
      showTransactionSuccess({
        title: 'Expense Recorded',
        subtitle: 'Disbursement posted to General Ledger and Check Register.',
        documentType: txnType,
        documentNumber: tx.checkNumber || tx.refNumber || 'EXP',
        amountLabel: formatCurrency(splitTotal, currency),
        statusLabel: 'Posted',
        details: [
          { label: 'Payee', value: payee.trim(), emphasis: true },
          { label: 'Date', value: txnDate, mono: true },
          ...(paidAccount ? [{ label: 'Paid From', value: paidAccount.accountName }] : []),
          { label: 'Split Lines', value: `${parsedLines.length} line${parsedLines.length === 1 ? '' : 's'}` },
        ],
      });
    } catch (err: any) {
      setFormError(err?.message || 'Failed to record expense');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVoidDirectExpense = async (tx: ApiBankTransaction) => {
    const reason = await appDialog.prompt({
      title: `Void ${tx.type} ${tx.checkNumber || tx.refNumber || tx.id}?`,
      message:
        'Voiding reverses the General Ledger journal entry and marks this bank register entry as voided.',
      label: 'Void reason',
      defaultValue: 'Entered in error',
      required: true,
      destructive: true,
    });
    if (!reason) return;
    setVoidingId(tx.id);
    try {
      await commercialApi.voidBankTransaction(
        tx.id,
        reason,
        `expense-void-${tx.id}-${Date.now()}`
      );
      setSelectedDirectTx(null);
      await loadExpensesData();
      triggerShortcutNotice(`Voided ${tx.checkNumber || tx.refNumber || tx.type}`, 'info');
    } catch (err: any) {
      setError(err?.message || 'Failed to void transaction');
    } finally {
      setVoidingId(null);
    }
  };

  const handleExportCsv = () => {
    downloadSafeCsv(
      `expenses-${new Date().toISOString().slice(0, 10)}.csv`,
      ['Date', 'Reference', 'Source', 'Type', 'Payee / Claimant', 'Expense Account', 'Payment Account', 'Memo', 'Status', 'Amount'],
      filteredRows.map(r => [
        r.date,
        r.refNumber,
        sourceLabel(r.source),
        r.txnTypeLabel,
        r.payee,
        r.expenseAccountName,
        r.paymentAccountName,
        r.memo,
        r.status,
        r.amount.toFixed(2),
      ])
    );
  };

  const directDrawerSections = useMemo<DetailSection[]>(() => {
    if (!selectedDirectTx) return [];
    return [
      {
        key: 'summary',
        title: 'Expense Transaction',
        fields: [
          {
            label: 'Reference',
            value: selectedDirectTx.checkNumber || selectedDirectTx.refNumber || `TX-${selectedDirectTx.id}`,
            mono: true,
          },
          { label: 'Date', value: selectedDirectTx.date, mono: true },
          { label: 'Type', value: selectedDirectTx.type },
          { label: 'Payee', value: selectedDirectTx.payee || '—' },
          {
            label: 'Amount',
            value: formatCurrency(Math.abs(selectedDirectTx.amount), currency),
            mono: true,
            tone: 'rose',
          },
          { label: 'Status', value: selectedDirectTx.status },
        ],
      },
      {
        key: 'accounts',
        title: 'Ledger & Bank Accounts',
        fields: [
          { label: 'Paid From', value: selectedDirectTx.accountName },
          {
            label: 'Expense Account',
            value: selectedDirectTx.offsetAccountName || selectedDirectTx.category || '—',
          },
          { label: 'Memo', value: selectedDirectTx.memo || '—' },
          {
            label: 'Reconciled',
            value: selectedDirectTx.reconciliationId ? `Yes (#${selectedDirectTx.reconciliationId})` : 'No',
          },
        ],
      },
    ];
  }, [selectedDirectTx, currency]);

  const maxCategorySpend = topCategories[0]?.total || 1;
  const selectedPaidAccount = bankAccounts.find(b => String(b.glAccountId) === bankGlAccountId);

  return (
    <PageShell>
      <PageHeader
        title="Expenses"
        subtitle="Record direct cash, bank, and card operating expenses alongside supplier bills and reimbursed claims."
        icon={<Receipt className="h-5 w-5" />}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={handleExportCsv}>
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                openViewTabTarget({ view: 'finance-controls', tab: 'expenses' });
                setCurrentView('finance-controls', { tab: 'expenses' });
              }}
            >
              <FileText className="h-3.5 w-3.5" />
              Expense Claims
            </Button>
            {canWriteBills && (
              <Button size="sm" variant="secondary" onClick={() => setIsEnterBillOpen(true)}>
                <Building2 className="h-3.5 w-3.5" />
                Enter Bill
              </Button>
            )}
            {canWriteBanking && (
              <Button size="sm" variant="primary" onClick={openRecordModal}>
                <Plus className="h-3.5 w-3.5" />
                Record Expense
              </Button>
            )}
          </div>
        }
      />

      {error && (
        <div className="mb-4">
          <InlineAlert tone="error" onDismiss={() => setError(null)}>
            {error}
          </InlineAlert>
        </div>
      )}

      {/* KPI Summary Strip */}
      <div className="mb-4 grid grid-cols-1 gap-3 min-[600px]:grid-cols-2 min-[1200px]:grid-cols-4">
        <MetricTile
          label="Total Operating Spend"
          value={formatCurrency(metrics.totalSpend, currency)}
          hint="Direct expenses + vendor bills + reimbursed claims"
          icon={<Wallet className="h-4 w-4" />}
          tone="blue"
        />
        <MetricTile
          label="Direct Expenses & Checks"
          value={formatCurrency(metrics.directTotal, currency)}
          hint={`${metrics.directCount} posted bank / cash / card disbursements`}
          icon={<CreditCard className="h-4 w-4" />}
          tone="neutral"
        />
        <MetricTile
          label="Vendor Bills (A/P)"
          value={formatCurrency(metrics.billsTotal, currency)}
          hint={`${metrics.billsCount} bills · ${formatCurrency(metrics.billsUnpaid, currency)} unpaid`}
          icon={<Building2 className="h-4 w-4" />}
          tone="amber"
        />
        <MetricTile
          label="Reimbursed Staff Claims"
          value={formatCurrency(metrics.reimbursedTotal, currency)}
          hint={
            metrics.pendingClaimsCount > 0
              ? `${metrics.reimbursedCount} settled · ${metrics.pendingClaimsCount} awaiting settlement`
              : `${metrics.reimbursedCount} settled employee claims`
          }
          icon={<Landmark className="h-4 w-4" />}
          tone="emerald"
        />
      </div>

      {/* Category Spend Overview */}
      {topCategories.length > 0 && (
        <Panel
          title="Top Expense Categories"
          description="Click any category to filter the register below."
          actions={
            accountFilter !== 'all' ? (
              <Button size="sm" variant="ghost" onClick={() => setAccountFilter('all')}>
                Clear category filter
              </Button>
            ) : null
          }
          className="mb-4"
        >
          <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2 min-[900px]:grid-cols-5">
            {topCategories.map(cat => {
              const pct = Math.max(6, Math.round((cat.total / maxCategorySpend) * 100));
              const isSelected = accountFilter === cat.name;
              return (
                <button
                  key={cat.name}
                  type="button"
                  onClick={() => setAccountFilter(isSelected ? 'all' : cat.name)}
                  className={`rounded-xl border p-3 text-left transition-colors ${
                    isSelected
                      ? 'border-brand-500 bg-brand-50/70 dark:border-brand-400 dark:bg-brand-500/10'
                      : 'border-slate-200 bg-slate-50/60 hover:bg-slate-100/70 dark:border-slate-800 dark:bg-slate-900/50 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <div className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100" title={cat.name}>
                    {cat.name}
                  </div>
                  <div className="mt-1 font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-white">
                    {formatCurrency(cat.total, currency)}
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                    <div
                      className="h-full rounded-full bg-brand-600 dark:bg-brand-400"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="mt-1 text-2xs text-slate-500 dark:text-slate-400">
                    {cat.count} {cat.count === 1 ? 'entry' : 'entries'}
                  </div>
                </button>
              );
            })}
          </div>
        </Panel>
      )}

      {/* Main Expenses Register */}
      <Panel bodyClassName="p-0">
        <div className="register-toolbar justify-between gap-3">
          <Tabs<ExpenseSourceTab>
            value={sourceTab}
            onChange={setSourceTab}
            tabs={[
              { id: 'all', label: 'All Expenses', badge: unifiedRows.length },
              { id: 'direct', label: 'Direct Expenses', badge: directExpenseTxns.length },
              { id: 'bills', label: 'Vendor Bills', badge: bills.length },
              { id: 'claims', label: 'Expense Claims', badge: claims.length },
            ]}
          />
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setIsOcrScannerOpen(true)}
              title="Scan a receipt or bill using AI OCR"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Scan Receipt
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void loadExpensesData()} disabled={loading}>
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </div>
        </div>

        {/* Filters Toolbar */}
        <div className="grid grid-cols-1 gap-2 border-b border-slate-200 px-4 py-3 dark:border-white/[0.08] min-[600px]:grid-cols-2 min-[1024px]:flex min-[1024px]:flex-wrap min-[1024px]:items-center">
          <div className="relative min-[600px]:col-span-2 min-[1024px]:min-w-44 min-[1024px]:flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" strokeWidth={1.75} aria-hidden="true" />
            <input
              type="search"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search payee, reference #, category, memo…"
              aria-label="Search expenses"
              className="app-input pl-9"
            />
          </div>
          <div className="w-full min-[1024px]:w-52">
            <select
              aria-label="Filter by expense account"
              value={accountFilter}
              onChange={e => setAccountFilter(e.target.value)}
              className="app-input"
            >
              <option value="all">All expense categories</option>
              {uniqueExpenseCategoryNames.map(name => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="w-full min-[1024px]:w-52">
            <select
              aria-label="Filter by payment account"
              value={paymentAccountFilter}
              onChange={e => setPaymentAccountFilter(e.target.value)}
              className="app-input"
            >
              <option value="all">All payment accounts</option>
              {uniquePaymentAccounts.map(name => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="w-full min-[1024px]:w-36">
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              className="app-input"
            >
              <option value="all">All statuses</option>
              <option value="posted">Posted</option>
              <option value="open">Open</option>
              <option value="paid">Paid</option>
              <option value="reimbursed">Reimbursed</option>
              <option value="voided">Voided</option>
            </select>
          </div>
          <div className="w-full min-[1024px]:w-36">
            <select
              aria-label="Filter by date range"
              value={datePreset}
              onChange={e => setDatePreset(e.target.value as DatePreset)}
              className="app-input"
            >
              <option value="all">All dates</option>
              <option value="this_month">This month</option>
              <option value="last_30">Last 30 days</option>
              <option value="this_year">This year</option>
            </select>
          </div>
        </div>

        {/* Table / Mobile Cards */}
        <div className="p-3 min-[600px]:p-5">
        <ContentReveal
          loading={loading && unifiedRows.length === 0}
          fallback={<LoadingState label="Loading expenses ledger..." rows={6} />}
          revealKey="expenses-register"
        >
        {filteredRows.length === 0 ? (
          <EmptyState
            icon={<Receipt className="h-6 w-6" />}
            title={unifiedRows.length === 0 ? 'No expenses recorded yet' : 'No expenses match your filters'}
            description={
              unifiedRows.length === 0
                ? 'Record direct cash, bank, or card expenses or enter vendor bills to track operating spend.'
                : 'Clear search terms or broaden date and status filters to view expense records.'
            }
            action={
              canWriteBanking ? (
                <Button size="sm" variant="primary" onClick={openRecordModal}>
                  <Plus className="h-3.5 w-3.5" />
                  Record Expense
                </Button>
              ) : undefined
            }
          />
        ) : isCompactCardLayout ? (
          <div className="compact-txn-list">
            {filteredRows.map(row => {
              const handleOpenRow = () => {
                if (row.source === 'direct' && row.rawDirect) {
                  setSelectedDirectTx(row.rawDirect);
                } else if (row.source === 'bill') {
                  openBillRecord({ billId: row.recordId, tab: 'bills' });
                  setCurrentView('bills');
                } else {
                  openViewTabTarget({ view: 'finance-controls', tab: 'expenses' });
                  setCurrentView('finance-controls', { tab: 'expenses' });
                }
              };
              const tone = statusTone(row.status);
              const compactTone: CompactStatusTone =
                tone === 'success' ? 'paid' : tone === 'warning' ? 'open' : tone === 'danger' ? 'danger' : 'neutral';
              return (
                <CompactTransactionCard
                  key={row.uid}
                  recordId={row.uid}
                  primaryId={row.refNumber}
                  badge={<CompactStatusPill tone={compactTone}>{row.status}</CompactStatusPill>}
                  amount={formatCurrency(row.amount, currency)}
                  amountTone="neutral"
                  subtitle={row.payee}
                  meta={
                    <CompactTxnMeta
                      items={[
                        formatCompactTxnDate(row.date),
                        row.txnTypeLabel || null,
                        row.expenseAccountName || null,
                        row.paymentAccountName || null,
                        row.memo ? (
                          <span className="max-w-full truncate" title={row.memo}>
                            {row.memo}
                          </span>
                        ) : null,
                      ]}
                    />
                  }
                  onClick={handleOpenRow}
                  actions={
                    row.source === 'direct' && row.rawDirect ? (
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          setSelectedDirectTx(row.rawDirect!);
                        }}
                        className="inline-flex items-center gap-1 text-2xs font-semibold text-brand-600 hover:underline dark:text-brand-400"
                      >
                        Inspect
                      </button>
                    ) : row.source === 'bill' ? (
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          openBillRecord({ billId: row.recordId, tab: 'bills' });
                          setCurrentView('bills');
                        }}
                        className="inline-flex items-center gap-1 text-2xs font-semibold text-brand-600 hover:underline dark:text-brand-400"
                      >
                        Bill <ExternalLink className="h-3 w-3" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          openViewTabTarget({ view: 'finance-controls', tab: 'expenses' });
                          setCurrentView('finance-controls', { tab: 'expenses' });
                        }}
                        className="inline-flex items-center gap-1 text-2xs font-semibold text-brand-600 hover:underline dark:text-brand-400"
                      >
                        Claim <ExternalLink className="h-3 w-3" />
                      </button>
                    )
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
                  <th>Date</th>
                  <th>Ref #</th>
                  <th>Source</th>
                  <th>Payee / Claimant</th>
                  <th>Expense Category</th>
                  <th>Paid From</th>
                  <th>Memo</th>
                  <th>Status</th>
                  <th className="text-right">Amount</th>
                  <th className="text-right">Open</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map(row => (
                  <tr
                    key={row.uid}
                    onClick={() => {
                      if (row.source === 'direct' && row.rawDirect) {
                        setSelectedDirectTx(row.rawDirect);
                      } else if (row.source === 'bill') {
                        openBillRecord({ billId: row.recordId, tab: 'bills' });
                        setCurrentView('bills');
                      } else {
                        openViewTabTarget({ view: 'finance-controls', tab: 'expenses' });
                        setCurrentView('finance-controls', { tab: 'expenses' });
                      }
                    }}
                    className="cursor-pointer"
                  >
                    <td className="font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {row.date || '—'}
                    </td>
                    <td className="font-mono font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                      {row.refNumber}
                    </td>
                    <td className="whitespace-nowrap">
                      <span className="text-slate-700 dark:text-slate-200">{row.txnTypeLabel}</span>
                    </td>
                    <td className="font-medium text-slate-900 dark:text-slate-100">
                      {row.payee}
                    </td>
                    <td className="text-slate-700 dark:text-slate-300">
                      {row.expenseAccountName}
                    </td>
                    <td className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {row.paymentAccountName}
                    </td>
                    <td className="max-w-[200px] truncate text-slate-500 dark:text-slate-400" title={row.memo}>
                      {row.memo || '—'}
                    </td>
                    <td className="whitespace-nowrap">
                      <StatusBadge tone={statusTone(row.status)}>{row.status}</StatusBadge>
                    </td>
                    <td className="text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                      {formatCurrency(row.amount, currency)}
                    </td>
                    <td className="text-right whitespace-nowrap" onClick={e => e.stopPropagation()}>
                      {row.source === 'direct' && row.rawDirect ? (
                        <button
                          type="button"
                          onClick={() => setSelectedDirectTx(row.rawDirect!)}
                          className="inline-flex items-center gap-1 text-2xs font-semibold text-brand-600 hover:underline dark:text-brand-400"
                        >
                          Inspect
                        </button>
                      ) : row.source === 'bill' ? (
                        <button
                          type="button"
                          onClick={() => {
                            openBillRecord({ billId: row.recordId, tab: 'bills' });
                            setCurrentView('bills');
                          }}
                          className="inline-flex items-center gap-1 text-2xs font-semibold text-brand-600 hover:underline dark:text-brand-400"
                        >
                          Bill <ExternalLink className="h-3 w-3" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            openViewTabTarget({ view: 'finance-controls', tab: 'expenses' });
                            setCurrentView('finance-controls', { tab: 'expenses' });
                          }}
                          className="inline-flex items-center gap-1 text-2xs font-semibold text-brand-600 hover:underline dark:text-brand-400"
                        >
                          Claim <ExternalLink className="h-3 w-3" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        </ContentReveal>
        </div>
      </Panel>

      {/* Direct Expense Detail Drawer */}
      <TransactionDetailDrawer
        open={Boolean(selectedDirectTx)}
        onClose={() => setSelectedDirectTx(null)}
        title={
          selectedDirectTx
            ? `${selectedDirectTx.type} ${selectedDirectTx.checkNumber || selectedDirectTx.refNumber || ''}`.trim()
            : 'Expense Details'
        }
        subtitle={selectedDirectTx?.payee || undefined}
        sections={directDrawerSections}
        actions={
          selectedDirectTx ? (
            <div className="flex flex-wrap items-center gap-2">
              {selectedDirectTx.journalTxnId != null && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    openJournalRecord({ recordId: selectedDirectTx.journalTxnId! });
                    setSelectedDirectTx(null);
                    setCurrentView('accounts');
                  }}
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  View GL Journal
                </Button>
              )}
              {canWriteBanking &&
                selectedDirectTx.status !== 'voided' &&
                !selectedDirectTx.reconciliationId && (
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={voidingId === selectedDirectTx.id}
                    onClick={() => void handleVoidDirectExpense(selectedDirectTx)}
                  >
                    <Ban className="h-3.5 w-3.5" />
                    Void Expense
                  </Button>
                )}
            </div>
          ) : null
        }
      />

      {/* Record Direct Expense Modal */}
      <ModalShell
        open={isRecordOpen}
        onClose={() => setIsRecordOpen(false)}
        size="3xl"
        titleId="record-direct-expense-title"
      >
        <ModalHeader
          titleId="record-direct-expense-title"
          title="Record Direct Expense"
          subtitle="Post a cash, bank, card, or cheque disbursement directly to the General Ledger and Check Register"
          icon={<Receipt className="h-4 w-4" />}
          tone="brand"
          onClose={() => setIsRecordOpen(false)}
        />
        <form onSubmit={handleCreateDirectExpense} className="flex min-h-0 flex-1 flex-col">
          <ModalBody className="space-y-4">
            {formError && <InlineAlert tone="error">{formError}</InlineAlert>}

            <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2 min-[900px]:grid-cols-4">
              <FormField label="Payment Type" required>
                <select
                  value={txnType}
                  onChange={e => setTxnType(e.target.value as DirectExpenseType)}
                  className="app-input"
                >
                  <option value="Debit">Expense / Bank Debit</option>
                  <option value="Check">Cheque</option>
                  <option value="Credit Card Charge">Credit Card Charge</option>
                  <option value="Fee">Bank / Service Fee</option>
                </select>
              </FormField>

              <FormField
                label="Payment Method"
                required
                hint={
                  selectedPaidAccount
                    ? `Available: ${formatCurrency(Number(selectedPaidAccount.glBalance ?? 0), currency)}`
                    : undefined
                }
              >
                <FinancialAccountSelector
                  accounts={bankAccounts}
                  value={bankGlAccountId}
                  onChange={val => {
                    setBankGlAccountId(val);
                    const picked = bankAccounts.find(b => String(b.glAccountId) === val);
                    const isCard =
                      picked?.accountType === 'CreditCard' ||
                      picked?.accountCategory === 'credit_card' ||
                      picked?.bankKind === 'credit_card';
                    if (isCard) {
                      setTxnType('Credit Card Charge');
                    } else if (txnType === 'Credit Card Charge') {
                      setTxnType('Debit');
                    }
                  }}
                  includeCreditCard
                  currency={currency}
                  className="app-input"
                  ariaLabel="Payment Method"
                  required
                />
              </FormField>

              <FormField label="Date" required>
                <input
                  type="date"
                  value={txnDate}
                  onChange={e => setTxnDate(e.target.value)}
                  className="app-input font-mono"
                  required
                />
              </FormField>

              <FormField label={txnType === 'Check' ? 'Cheque # (auto if blank)' : 'Reference #'}>
                <input
                  type="text"
                  value={refNumber}
                  onChange={e => setRefNumber(e.target.value)}
                  placeholder={txnType === 'Check' ? 'Auto-assign' : 'Receipt / Ref #'}
                  className="app-input font-mono"
                />
              </FormField>
            </div>

            <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
              <FormField label="Payee / Vendor" required>
                <input
                  type="text"
                  value={payee}
                  onChange={e => setPayee(e.target.value)}
                  list="expense-vendor-datalist"
                  placeholder="Type payee or pick supplier"
                  className="app-input"
                  required
                />
                <datalist id="expense-vendor-datalist">
                  {Array.from(new Set(vendors.map(v => v.companyName).filter(Boolean))).map(name => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </FormField>

              <FormField label="Memo / Purpose">
                <input
                  type="text"
                  value={memo}
                  onChange={e => setMemo(e.target.value)}
                  placeholder="e.g. Monthly press electricity, fuel voucher, paper courier"
                  className="app-input"
                />
              </FormField>
            </div>

            {/* Expense Split Lines */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2 dark:border-slate-800">
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                  Expense Account Breakdown
                </span>
                <Button type="button" size="sm" variant="ghost" onClick={handleAddLine}>
                  <Plus className="h-3.5 w-3.5" />
                  Add Split Line
                </Button>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {lines.map((line, idx) => (
                  <div
                    key={line.id}
                    className="grid grid-cols-1 gap-2 p-3 min-[600px]:grid-cols-[1.5fr_1.2fr_0.9fr_auto] min-[600px]:items-center"
                  >
                    <select
                      aria-label={`Expense account line ${idx + 1}`}
                      value={line.accountId}
                      onChange={e => updateLine(line.id, { accountId: e.target.value })}
                      className="app-input text-xs"
                      required
                    >
                      {expenseAccounts.map(a => (
                        <option key={a.id} value={a.id}>
                          {a.code} · {a.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      aria-label={`Line memo ${idx + 1}`}
                      value={line.memo}
                      onChange={e => updateLine(line.id, { memo: e.target.value })}
                      placeholder="Line description (optional)"
                      className="app-input text-xs"
                    />
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      aria-label={`Line amount ${idx + 1}`}
                      value={line.amount}
                      onChange={e => updateLine(line.id, { amount: e.target.value })}
                      placeholder="0.00"
                      className="app-input text-right font-mono tabular-nums text-xs"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => handleRemoveLine(line.id)}
                      disabled={lines.length <= 1}
                      aria-label={`Remove split line ${idx + 1}`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-3 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900/60">
                <span className="font-medium text-slate-600 dark:text-slate-300">
                  Total Expense Disbursement
                </span>
                <span className="font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-white">
                  {formatCurrency(splitTotal, currency)}
                </span>
              </div>
            </div>
          </ModalBody>
          <ModalFooter
            onCancel={() => setIsRecordOpen(false)}
            submitLabel="Record & Post Expense"
            disabled={submitting || splitTotal <= 0 || !bankGlAccountId}
            busy={submitting}
            tone="brand"
          />
        </form>
      </ModalShell>
    </PageShell>
  );
};
