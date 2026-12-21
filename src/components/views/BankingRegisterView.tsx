import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AiAssistPanel } from '../ai/AiAssistPanel';
import { useAccounting } from '../../context/AccountingContext';
import { downloadSafeCsv } from '../../utils/csv';
import { useAuth } from '../../context/AuthContext';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { ACCOUNTING_UPDATED_EVENT, accountingApi, ApiAccount } from '../../services/accountingApi';
import { ApiBankAccount, ApiBankTransaction, commercialApi } from '../../services/commercialApi';
import { formatCurrency } from '../../utils/currency';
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
  TransactionBulkActionToolbar,
  TransactionAuditTimeline,
  useTransactionAudit,
  createTransactionRef,
  type DetailSection,
} from '../../transaction-interaction';
import {
  CreditCard,
  CheckSquare,
  Square,
  Search,
  Scale,
  CheckCircle2,
  Copy,
  ArrowLeftRight,
  Plus,
  Upload,
  SlidersHorizontal,
  Printer,
  Ban,
  Loader2,
  Trash2,
  Eye,
  Download,
  BookOpen,
  Layers,
  Wallet,
  Landmark,
  Smartphone,
  FileText,
  Pencil,
  Banknote,
} from 'lucide-react';
import {
  Button,
  CompactStatusPill,
  CompactTransactionCard,
  CompactTxnMeta,
  FormField,
  InlineAlert,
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
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { TableSelectionBar } from '../common/TableSelectionBar';
import {
  FinancialAccountSelector,
  FINANCIAL_CATEGORY_LABELS,
} from '../common/FinancialAccountSelector';
import type { ApiAccountStatement, ApiFinancialAccountsSummary } from '../../services/commercialApi';

interface BankRegisterTableProps {
  transactions: ApiBankTransaction[];
  allTransactions: ApiBankTransaction[];
  currency: string;
  tableDensity?: string;
  authenticated: boolean;
  permissions: string[];
  role: string | null;
  companyId: number | null;
  canWrite: boolean;
  onSelectBankAccount: (glAccountId: number) => void;
  onOpenGlAccount: (accountId: number) => void;
  reload: () => Promise<void> | void;
  notify: (message: string, tone?: 'success' | 'error' | 'warning' | 'info') => void;
}

const bankTxRef = (tx: ApiBankTransaction) =>
  createTransactionRef(tx, {
    moduleKey: 'banking',
    entityType: 'bank_transaction',
    id: (t) => t.id,
    number: (t) => t.checkNumber || t.refNumber || t.type,
    status: (t) => t.status,
  });

const bankRefLabel = (tx: ApiBankTransaction) => tx.checkNumber || tx.refNumber || tx.type;

function buildBankSections(
  tx: ApiBankTransaction,
  currency: string,
  onOpenGlAccount: (accountId: number) => void
): DetailSection[] {
  const isDeposit = tx.amount >= 0;
  const sections: DetailSection[] = [
    {
      key: 'txn',
      title: 'Transaction',
      fields: [
        { label: 'Reference', value: bankRefLabel(tx), mono: true },
        { label: 'Date', value: tx.date, mono: true },
        { label: 'Type', value: tx.type },
        { label: 'Direction', value: isDeposit ? 'Deposit (+)' : 'Payment (-)' },
        { label: 'Amount', value: formatCurrency(Math.abs(tx.amount), currency), mono: true, tone: isDeposit ? 'emerald' : 'rose' },
        { label: 'Status', value: tx.status },
        { label: 'Cleared', value: tx.cleared ? 'Yes' : 'No' },
        { label: 'Reconciled', value: tx.reconciliationId ? `Yes (#${tx.reconciliationId})` : 'No' },
      ],
    },
    {
      key: 'classification',
      title: 'Classification',
      fields: [
        { label: 'Bank account', value: tx.accountName },
        { label: 'Category', value: tx.category || '—' },
        {
          label: 'Offset account',
          value:
            tx.offsetAccountId != null
              ? `${tx.offsetAccountName || ''}`.trim() || `#${tx.offsetAccountId}`
              : '—',
        },
        { label: 'Running balance', value: tx.status === 'posted' ? formatCurrency(tx.runningBalance, currency) : '—', mono: true },
      ],
    },
    {
      key: 'source',
      title: 'Source & links',
      fields: [
        { label: 'Payee / payer', value: tx.payee },
        { label: 'Memo', value: tx.memo || '—', span: 2 },
        { label: 'Journal txn', value: tx.journalTxnId ? `#${tx.journalTxnId}` : '—', mono: true },
        { label: 'Check #', value: tx.checkNumber || '—', mono: true },
        { label: 'Print later', value: tx.printLater ? 'Yes' : 'No' },
        { label: 'Printed at', value: tx.printedAt || '—' },
      ],
    },
  ];
  if (tx.offsetAccountId != null) {
    sections.push({
      key: 'related',
      title: 'Related records',
      content: (
        <div className="flex flex-wrap gap-2 text-2xs">
          {tx.journalTxnId != null && (
            <button
              type="button"
              onClick={() => onOpenGlAccount(tx.offsetAccountId as number)}
              className="rounded border border-slate-300 dark:border-slate-700 px-2 py-1 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Open in General Ledger
            </button>
          )}
          {tx.reconciliationId != null && (
            <span className="rounded border border-emerald-300 dark:border-emerald-800 px-2 py-1 text-emerald-700 dark:text-emerald-300">
              Reconciled #{tx.reconciliationId}
            </span>
          )}
        </div>
      ),
    });
  }
  return sections;
}

function BankRegisterInner({
  transactions,
  allTransactions,
  currency,
  tableDensity,
  authenticated,
  permissions,
  role,
  companyId,
  canWrite,
  onSelectBankAccount,
  onOpenGlAccount,
  reload,
  notify,
}: BankRegisterTableProps) {
  const { width } = useResponsiveHeader();
  const isCompactCardLayout = width < 1200;
  const selection = useTransactionSelection();
  const [detail, setDetail] = useState<ApiBankTransaction | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    point: { x: number; y: number };
    tx: ApiBankTransaction;
    resolved: ResolvedAdvancedAction<ApiBankTransaction>[];
    ctx: ActionEligibilityContext<ApiBankTransaction>;
  } | null>(null);

  useEffect(() => {
    selection.setOrderedIds(transactions.map((t) => t.id));
  }, [transactions, selection]);

  const ctxFor = useCallback(
    (tx: ApiBankTransaction): ActionEligibilityContext<ApiBankTransaction> => {
      const caps: string[] = [];
      if (tx.status === 'posted') caps.push('posted');
      if (tx.cleared) caps.push('cleared');
      if (tx.reconciliationId) caps.push('reconciled');
      if (tx.printLater && !tx.printedAt) caps.push('print_queued');
      return {
        authenticated,
        permissions,
        role,
        companyId,
        moduleKey: 'banking',
        entityType: 'bank_transaction',
        record: tx,
        recordStatus: tx.status,
        recordCapabilities: caps,
      };
    },
    [authenticated, permissions, role, companyId]
  );

  const buildActions = useCallback(
    (tx: ApiBankTransaction): AdvancedActionDefinition<ApiBankTransaction>[] => {
      const defs: AdvancedActionDefinition<ApiBankTransaction>[] = [
        {
          id: 'view',
          label: 'View Transaction',
          icon: <Eye className="w-3.5 h-3.5" />,
          group: 'view',
          groupLabel: 'Transaction',
          requiredPermission: 'banking:read',
          execute: async () => setDetail(tx),
        },
        {
          id: 'copy-ref',
          label: 'Copy Reference',
          icon: <Copy className="w-3.5 h-3.5" />,
          group: 'admin',
          groupLabel: 'Other',
          requiredPermission: 'banking:read',
          execute: async () => {
            await navigator.clipboard?.writeText(bankRefLabel(tx));
            notify(`Copied ${bankRefLabel(tx)}`);
          },
        },
      ];
      if (canWrite && tx.status === 'posted' && !tx.reconciliationId) {
        defs.push({
          id: 'toggle-cleared',
          label: tx.cleared ? 'Mark Uncleared' : 'Mark Cleared',
          icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />,
          group: 'process',
          groupLabel: 'Reconciliation',
          requiredPermission: 'banking:write',
          execute: async () => {
            await commercialApi.toggleCleared(tx.id, !tx.cleared);
            await reload();
          },
        });
      }
      if (canWrite && tx.status === 'posted' && tx.printLater && !tx.printedAt) {
        defs.push({
          id: 'mark-printed',
          label: 'Mark Check Printed',
          icon: <Printer className="w-3.5 h-3.5" />,
          group: 'process',
          groupLabel: 'Reconciliation',
          requiredPermission: 'banking:write',
          execute: async () => {
            await commercialApi.markChecksPrinted([tx.id]);
            notify(`Marked ${bankRefLabel(tx)} printed`);
            await reload();
          },
        });
      }
      if (canWrite && tx.status === 'posted' && !tx.reconciliationId) {
        defs.push({
          id: 'void',
          label: 'Void Transaction (Reverse GL)',
          icon: <Ban className="w-3.5 h-3.5 text-rose-600" />,
          group: 'danger',
          groupLabel: 'Sensitive operations',
          destructive: true,
          risk: 'destructive',
          requiredPermission: 'banking:write',
          confirmation: {
            title: `Void ${bankRefLabel(tx)}`,
            message: 'Void this bank transaction and reverse its GL impact?',
            confirmLabel: 'Void',
            destructive: true,
            requireReason: true,
            reasonLabel: 'Void reason',
          },
          execute: async (_ctx, helpers) => {
            await commercialApi.voidBankTransaction(tx.id, helpers.reason || 'Voided in register', `bank-void-${tx.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
            notify(`Voided ${bankRefLabel(tx)} & reversed GL`);
            await reload();
          },
        });
      }
      defs.push({
        id: 'open-bank-account',
        label: 'Open Bank Account',
        icon: <ArrowLeftRight className="w-3.5 h-3.5" />,
        group: 'navigation',
        groupLabel: 'Navigation',
        requiredPermission: 'banking:read',
        execute: async () => onSelectBankAccount(tx.accountId),
      });
      if (tx.offsetAccountId != null) {
        defs.push({
          id: 'open-gl-account',
          label: 'Open GL Account',
          icon: <Layers className="w-3.5 h-3.5" />,
          group: 'navigation',
          groupLabel: 'Navigation',
          requiredPermission: 'accounts:read',
          execute: async () => onOpenGlAccount(tx.offsetAccountId as number),
        });
      }
      defs.push({
        id: 'audit',
        label: 'View Audit History',
        icon: <BookOpen className="w-3.5 h-3.5" />,
        group: 'investigate',
        groupLabel: 'Investigation',
        requiredPermission: 'audit:read',
        execute: async () => setDetail(tx),
      });
      return defs;
    },
    [canWrite, notify, onOpenGlAccount, onSelectBankAccount, reload]
  );

  const executeFrom = useCallback(
    (ctx: ActionEligibilityContext<ApiBankTransaction>) =>
      async (action: ResolvedAdvancedAction<ApiBankTransaction>) => {
        const def = action.definition;
        if (typeof def.execute === 'function') {
          await def.execute(ctx, { notify });
        }
      },
    [notify]
  );

  const detailRef = useMemo(() => (detail ? bankTxRef(detail) : null), [detail]);
  const audit = useTransactionAudit(undefined, detailRef, Boolean(detail));
  const canReadAudit = permissions.includes('audit:read');
  const allSelected = transactions.length > 0 && transactions.every((t) => selection.isSelected(t.id));
  const selected = allTransactions.filter((t) => selection.isSelected(t.id));
  const cellPad = tableDensity === 'compact' ? 'px-3 py-2' : 'px-3 py-3';

  const markPrintedBulk: AdvancedActionDefinition<ApiBankTransaction> = {
    id: 'bulk-mark-printed',
    label: 'Mark Printed',
    icon: <Printer className="w-3.5 h-3.5" />,
    group: 'process',
    requiredPermission: 'banking:write',
    applicableStatuses: ['posted'],
    isEnabled: (ctx) => {
      const tx = ctx.record as ApiBankTransaction;
      return tx.printLater && !tx.printedAt
        ? { enabled: true }
        : { enabled: false, reason: 'Not queued for printing' };
    },
    confirmation: {
      title: 'Mark selected checks printed',
      message: 'Mark the selected queued checks as printed?',
      confirmLabel: 'Mark Printed',
    },
    execute: async (ctx) => {
      const tx = ctx.record as ApiBankTransaction;
      await commercialApi.markChecksPrinted([tx.id]);
      return { status: 'success', message: `Marked ${bankRefLabel(tx)} printed` };
    },
  };

  const exportSelected = () => {
    downloadSafeCsv(
      'bank-register-selection.csv',
      ['Date', 'Reference', 'Payee', 'Type', 'Category', 'Amount', 'Cleared', 'Status'],
      selected.map((t) => [
        t.date,
        bankRefLabel(t),
        t.payee,
        t.type,
        t.category,
        t.amount,
        t.cleared ? 'Yes' : 'No',
        t.status,
      ])
    );
    notify(`Exported ${selected.length} transaction(s)`);
  };

  return (
    <>
      <TableSelectionBar
        count={selected.length}
        onExportCsv={exportSelected}
        onClear={() => selection.clear()}
      >
        <TransactionBulkActionToolbar
          definitions={[markPrintedBulk]}
          records={selected}
          getRef={bankTxRef}
          buildContext={ctxFor}
          notify={notify}
        />
      </TableSelectionBar>

      {isCompactCardLayout ? (
        <div className="space-y-2.5">
          {transactions.length > 0 && (
            <div className="surface px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
              <label className="inline-flex items-center gap-2 font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  aria-label="Select all transactions"
                  checked={allSelected}
                  onChange={() => (allSelected ? selection.clear() : selection.selectAll(transactions.map((t) => t.id)))}
                />
                <span>Select all transactions ({transactions.length})</span>
              </label>
            </div>
          )}
          {transactions.length === 0 ? (
            <div className="surface px-4 py-10 text-center text-xs text-slate-400">
              No bank register entries match your filter.
            </div>
          ) : (
            <div className="compact-txn-list">
            {transactions.map((tx) => {
              const isDisbursement = tx.amount < 0;
              const refLabel = bankRefLabel(tx);
              const ctx = ctxFor(tx);
              const resolved = resolveActions(buildActions(tx), ctx);
              const isSelected = selection.isSelected(tx.id);
              const statusTone: CompactStatusTone =
                tx.status === 'posted' ? 'paid' : tx.status === 'voided' ? 'danger' : 'open';
              const statusLabel =
                tx.status === 'posted' ? 'Posted' : tx.status === 'voided' ? 'Voided' : 'Pending';
              const amountTone: CompactAmountTone =
                tx.status === 'voided' ? 'paid' : isDisbursement ? 'danger' : 'positive';
              return (
                <CompactTransactionCard
                  key={tx.id}
                  recordId={`bank-transaction-${tx.id}`}
                  selected={isSelected}
                  onToggleSelect={() => selection.toggle(tx.id)}
                  selectLabel={`Select ${refLabel}`}
                  muted={tx.status === 'voided'}
                  onClick={() => setDetail(tx)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({ point: { x: e.clientX, y: e.clientY }, tx, resolved, ctx });
                  }}
                  primaryId={refLabel}
                  badge={<CompactStatusPill tone={statusTone}>{statusLabel}</CompactStatusPill>}
                  amount={`${isDisbursement ? '-' : '+'}${formatCurrency(Math.abs(tx.amount), currency)}`}
                  amountTone={amountTone}
                  subtitle={tx.payee}
                  meta={
                    <CompactTxnMeta
                      items={[
                        formatCompactTxnDate(tx.date),
                        tx.reconciliationId ? 'Reconciled' : null,
                        tx.offsetAccountName || tx.category || null,
                        tx.status === 'posted'
                          ? `Running Bal ${formatCurrency(tx.runningBalance, currency)}`
                          : null,
                        tx.cleared ? 'Cleared' : null,
                        tx.memo || null,
                      ]}
                    />
                  }
                  actions={
                    resolved.length > 0 ? (
                      <TransactionActionMenu
                        label={`Actions for ${refLabel}`}
                        actions={resolved}
                        executionContext={ctx}
                        idempotencyRecordKey={tx.id}
                        notify={notify}
                        onExecuteAction={executeFrom(ctx)}
                        triggerVariant="ghost"
                      />
                    ) : undefined
                  }
                />
              );
            })}
            </div>
          )}
        </div>
      ) : (
        <div className="surface overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="w-8">
                    <input
                      type="checkbox"
                      aria-label="Select all transactions"
                      checked={allSelected}
                      onChange={() => (allSelected ? selection.clear() : selection.selectAll(transactions.map((t) => t.id)))}
                    />
                  </th>
                  <th className="w-24">Date</th>
                  <th className="w-28">Ref / Chk #</th>
                  <th>Payee / Memo</th>
                  <th className="w-40">Category / Offset</th>
                  <th className="w-16 text-center">Clr</th>
                  <th className="w-28 text-right">Payment (-)</th>
                  <th className="w-28 text-right">Deposit (+)</th>
                  <th className="w-32 text-right">Running Bal</th>
                  <th className="w-16 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="font-mono">
                {transactions.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-10 text-center font-sans text-slate-400">
                      No bank register entries match your filter.
                    </td>
                  </tr>
                ) : (
                  transactions.map((tx) => {
                    const isDisbursement = tx.amount < 0;
                    const refLabel = bankRefLabel(tx);
                    const ctx = ctxFor(tx);
                    const resolved = resolveActions(buildActions(tx), ctx);
                    const isSelected = selection.isSelected(tx.id);
                    return (
                      <tr
                        key={tx.id}
                        onClick={() => setDetail(tx)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setContextMenu({ point: { x: e.clientX, y: e.clientY }, tx, resolved, ctx });
                        }}
                        className={`cursor-pointer transition-colors ${
                          tx.status === 'voided' ? 'opacity-50 line-through' : ''
                        } ${isSelected ? 'row-selected' : ''}`}
                      >
                        <td className={`${cellPad} align-top`} onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={`Select ${refLabel}`}
                            checked={isSelected}
                            onChange={(e) => selection.toggle(tx.id, { shiftKey: (e.nativeEvent as MouseEvent).shiftKey })}
                          />
                        </td>
                        <td className={`${cellPad} text-slate-600 dark:text-slate-400 whitespace-nowrap align-top`}>{tx.date}</td>
                        <td className={`${cellPad} font-bold whitespace-nowrap align-top`}>
                          {refLabel}
                          {tx.reconciliationId && (
                            <span className="ml-1 text-2xs text-emerald-600" title="Reconciled">[R]</span>
                          )}
                        </td>
                        <td className={`${cellPad} font-sans align-top`}>
                          <div className="font-semibold text-slate-900 dark:text-white">{tx.payee}</div>
                          <div className="text-2xs text-slate-500 italic">{tx.memo || tx.type}</div>
                        </td>
                        <td className={`${cellPad} font-sans text-2xs text-slate-600 dark:text-slate-400 align-top`}>
                          {tx.offsetAccountName || tx.category || '—'}
                        </td>
                        <td className={`${cellPad} text-center align-top`}>
                          {tx.cleared ? (
                            <CheckSquare className="w-4 h-4 text-emerald-600 mx-auto" />
                          ) : (
                            <Square className="w-4 h-4 text-slate-300 mx-auto" />
                          )}
                        </td>
                        <td className={`${cellPad} text-right font-bold tabular-nums align-top`}>
                          {isDisbursement ? formatCurrency(Math.abs(tx.amount), currency) : ''}
                        </td>
                        <td className={`${cellPad} text-right font-bold tabular-nums text-emerald-600 dark:text-emerald-400 align-top`}>
                          {!isDisbursement ? formatCurrency(tx.amount, currency) : ''}
                        </td>
                        <td className={`${cellPad} text-right font-bold tabular-nums bg-slate-50/60 dark:bg-white/[0.02] align-top`}>
                          {tx.status === 'posted' ? formatCurrency(tx.runningBalance, currency) : '—'}
                        </td>
                        <td className={`${cellPad} text-right font-sans align-top`} onClick={(e) => e.stopPropagation()}>
                          {resolved.length > 0 && (
                            <TransactionActionMenu
                              label={`Actions for ${refLabel}`}
                              actions={resolved}
                              executionContext={ctx}
                              idempotencyRecordKey={tx.id}
                              notify={notify}
                              onExecuteAction={executeFrom(ctx)}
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
        </div>
      )}

      <TransactionDetailDrawer
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        title={detail ? `Bank Transaction ${bankRefLabel(detail)}` : 'Bank Transaction'}
        number={detail?.date}
        typeLabel={detail?.type}
        statusBadge={
          detail ? (
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-2xs font-bold ${
                detail.status === 'posted'
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                  : detail.status === 'voided'
                    ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                    : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
              }`}
            >
              {detail.status}
            </span>
          ) : null
        }
        sections={detail ? buildBankSections(detail, currency, onOpenGlAccount) : []}
        actions={
          detail
            ? (() => {
                const ctx = ctxFor(detail);
                const resolved = resolveActions(buildActions(detail), ctx);
                return resolved.length > 0 ? (
                  <TransactionActionMenu
                    label={`Actions for ${bankRefLabel(detail)}`}
                    actions={resolved}
                    executionContext={ctx}
                    idempotencyRecordKey={detail.id}
                    notify={notify}
                    onExecuteAction={executeFrom(ctx)}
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
          label={`Actions for ${bankRefLabel(contextMenu.tx)}`}
          executionContext={contextMenu.ctx}
          idempotencyRecordKey={contextMenu.tx.id}
          notify={notify}
          onExecuteAction={executeFrom(contextMenu.ctx)}
          onClose={() => setContextMenu(null)}
        />
      )}
    </>
  );
}

export const BankRegisterTable: React.FC<BankRegisterTableProps> = (props) => (
  <TransactionSelectionProvider>
    <BankRegisterInner {...props} />
  </TransactionSelectionProvider>
);

export const BankingRegisterView: React.FC = () => {
  const { width: statementViewportWidth } = useResponsiveHeader();
  const isCompactCardLayout = statementViewportWidth < 1200;
  const { setCurrentView, companyProfile, tableDensity, triggerShortcutNotice } = useAccounting();
  const { activeCompany, hasPermission, authenticated, permissions } = useAuth();
  const currency = companyProfile.currency || 'K';
  const canWrite = hasPermission('banking:write');

  // Base lists (accounts/summary/rules/chart/vendors) are company-scoped and
  // seeded from cache; transactions are cached per GL account inside
  // `loadData`. The date-ranged statement fetch stays uncached.
  const initialBaseCache = useMemo(
    () =>
      getViewCache<{
        bankAccounts: ApiBankAccount[];
        summary: ApiFinancialAccountsSummary | null;
        rules: any[];
        accounts: ApiAccount[];
        vendors: any[];
      }>('banking-register:base', activeCompany?.id),
    [activeCompany?.id]
  );
  const [bankAccounts, setBankAccounts] = useState<ApiBankAccount[]>(() => initialBaseCache?.bankAccounts ?? []);
  const [summary, setSummary] = useState<ApiFinancialAccountsSummary | null>(
    () => initialBaseCache?.summary ?? null
  );
  const [categoryTab, setCategoryTab] = useState<'all' | 'cash' | 'bank' | 'mobile_money' | 'credit_card'>('all');
  const [viewMode, setViewMode] = useState<'register' | 'statement'>('register');
  const [selectedGlAccountId, setSelectedGlAccountId] = useState<number>(0);
  const [transactions, setTransactions] = useState<ApiBankTransaction[]>([]);
  const [rules, setRules] = useState<any[]>(() => initialBaseCache?.rules ?? []);
  const [accounts, setAccounts] = useState<ApiAccount[]>(() => initialBaseCache?.accounts ?? []);
  const [vendors, setVendors] = useState<any[]>(() => initialBaseCache?.vendors ?? []);

  // Account Statement state
  const [statement, setStatement] = useState<ApiAccountStatement | null>(null);
  const [stmtLoading, setStmtLoading] = useState(false);
  const [stmtStartDate, setStmtStartDate] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return d.toISOString().slice(0, 10);
  });
  const [stmtEndDate, setStmtEndDate] = useState(() => new Date().toISOString().slice(0, 10));

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [clearedFilter, setClearedFilter] = useState<'all' | 'cleared' | 'uncleared' | 'pending_import'>('all');

  // Pending feed categorization state per row
  const [catSelection, setCatSelection] = useState<Record<number, number>>({});

  // Modals: Check/Expense, Deposit, Transfer, Import, Rules, Account Create/Edit
  const [modalKind, setModalKind] = useState<'expense' | 'deposit' | 'transfer' | 'import' | 'rules' | 'account' | null>(null);
  const [editingBankAcct, setEditingBankAcct] = useState<ApiBankAccount | null>(null);

  // Add / Edit Financial Account form
  const [acctCategory, setAcctCategory] = useState<'cash' | 'bank' | 'mobile_money' | 'credit_card'>('bank');
  const [acctName, setAcctName] = useState('');
  const [acctCode, setAcctCode] = useState('');
  const [acctInstitution, setAcctInstitution] = useState('');
  const [acctMask, setAcctMask] = useState('');
  const [acctOpeningBal, setAcctOpeningBal] = useState('');
  const [acctOpeningDate, setAcctOpeningDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [acctDesc, setAcctDesc] = useState('');
  const [acctIsActive, setAcctIsActive] = useState(true);

  // Expense / Check form
  const [expPaymentAcctId, setExpPaymentAcctId] = useState<number>(0);
  const [expType, setExpType] = useState<'Check' | 'Debit' | 'Credit Card Charge' | 'Fee'>('Check');
  const [expPayee, setExpPayee] = useState('');
  const [expVendorId, setExpVendorId] = useState('');
  const [expOffsetAcctId, setExpOffsetAcctId] = useState<number>(0);
  const [expAmount, setExpAmount] = useState('0');
  const [expCheckNum, setExpCheckNum] = useState('');
  const [expPrintLater, setExpPrintLater] = useState(false);
  const [expDate, setExpDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [expMemo, setExpMemo] = useState('');

  // Deposit form
  const [depPaymentAcctId, setDepPaymentAcctId] = useState<number>(0);
  const [depFrom, setDepFrom] = useState('');
  const [depSourceAcctId, setDepSourceAcctId] = useState<number>(0);
  const [depAmount, setDepAmount] = useState('0');
  const [depDate, setDepDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [depMemo, setDepMemo] = useState('');

  // Transfer form (supports same-category & cross-category + optional fee)
  const [xferFromAcctId, setXferFromAcctId] = useState<number>(0);
  const [xferToAcctId, setXferToAcctId] = useState<number>(0);
  const [xferAmount, setXferAmount] = useState('0');
  const [xferFeeAmount, setXferFeeAmount] = useState('');
  const [xferFeeAcctId, setXferFeeAcctId] = useState<number>(0);
  const [xferDate, setXferDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [xferRefNum, setXferRefNum] = useState('');
  const [xferMemo, setXferMemo] = useState('');

  // Import CSV/OFX form
  const [importText, setImportText] = useState('');
  const [importAutoApply, setImportAutoApply] = useState(true);

  // Rule form
  const [ruleName, setRuleName] = useState('');
  const [ruleField, setRuleField] = useState<'payee' | 'memo' | 'amount'>('payee');
  const [rulePattern, setRulePattern] = useState('');
  const [ruleTargetAcctId, setRuleTargetAcctId] = useState<number>(0);

  const loadData = useCallback(async () => {
    if (!getViewCache('banking-register:base', activeCompany?.id)) {
      setLoading(true);
    }
    setErrorMsg(null);
    try {
      const [baList, sumRes, ruleList, acctList, vList] = await Promise.all([
        commercialApi.listBankAccounts(),
        commercialApi.getFinancialAccountsSummary().catch(() => null),
        commercialApi.listBankRules(),
        accountingApi.listAccounts(),
        commercialApi.listVendors(),
      ]);
      setBankAccounts(baList);
      setSummary(sumRes);
      setRules(ruleList);
      setAccounts(acctList);
      setVendors(vList);
      setViewCache(
        'banking-register:base',
        { bankAccounts: baList, summary: sumRes, rules: ruleList, accounts: acctList, vendors: vList },
        activeCompany?.id
      );

      const activeGl = selectedGlAccountId && baList.some(b => b.glAccountId === selectedGlAccountId)
        ? selectedGlAccountId
        : baList[0]?.glAccountId || 0;
      if (activeGl !== selectedGlAccountId) {
        setSelectedGlAccountId(activeGl);
      }
      if (activeGl) {
        const txnsKey = `banking-register:txns:${activeGl}`;
        const txnsCached = getViewCache<ApiBankTransaction[]>(txnsKey, activeCompany?.id);
        if (txnsCached) {
          setTransactions(txnsCached);
          setLoading(false);
        } else {
          setLoading(true);
        }
        const txns = await commercialApi.listBankTransactions({ accountId: activeGl });
        setTransactions(txns);
        setViewCache(txnsKey, txns, activeCompany?.id);
      } else {
        setTransactions([]);
      }

      const expAcct = acctList.find(a => a.account_type === 'Expense' && a.is_active);
      const feeAcct = acctList.find(a => a.code === '6810' && a.is_active) || expAcct;
      const revAcct = acctList.find(a => a.account_type === 'Income' && a.is_active);
      if (expAcct && !expOffsetAcctId) {
        setExpOffsetAcctId(expAcct.id);
        setRuleTargetAcctId(expAcct.id);
      }
      if (feeAcct && !xferFeeAcctId) {
        setXferFeeAcctId(feeAcct.id);
      }
      if (revAcct && !depSourceAcctId) {
        setDepSourceAcctId(revAcct.id);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load bank register');
    } finally {
      setLoading(false);
    }
  }, [activeCompany?.id, selectedGlAccountId, expOffsetAcctId, xferFeeAcctId, depSourceAcctId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    const handler = () => loadData();
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, handler);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, handler);
  }, [loadData]);

  const loadStatement = useCallback(async () => {
    if (!selectedGlAccountId || viewMode !== 'statement') return;
    setStmtLoading(true);
    try {
      const stmt = await commercialApi.getAccountStatement(selectedGlAccountId, {
        startDate: stmtStartDate || undefined,
        endDate: stmtEndDate || undefined,
      });
      setStatement(stmt);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load account statement');
    } finally {
      setStmtLoading(false);
    }
  }, [selectedGlAccountId, viewMode, stmtStartDate, stmtEndDate]);

  useEffect(() => {
    void loadStatement();
  }, [loadStatement]);

  const pendingFeedItems = transactions.filter(t => t.status === 'pending_import');
  const printQueueChecks = transactions.filter(t => t.status === 'posted' && t.printLater && !t.printedAt);

  const visibleTxs = transactions.filter(tx => {
    if (clearedFilter === 'cleared' && !tx.cleared) return false;
    if (clearedFilter === 'uncleared' && (tx.cleared || tx.status === 'pending_import')) return false;
    if (clearedFilter === 'pending_import' && tx.status !== 'pending_import') return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      (tx.payee || '').toLowerCase().includes(q) ||
      (tx.memo || '').toLowerCase().includes(q) ||
      (tx.refNumber || '').toLowerCase().includes(q) ||
      (tx.category || '').toLowerCase().includes(q)
    );
  });

  const handleExpenseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!expPaymentAcctId) {
      setErrorMsg('Select a Payment Method before posting.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await commercialApi.recordExpenseOrCheck({
        bankGlAccountId: expPaymentAcctId,
        txnDate: expDate,
        payee: expPayee,
        txnType: expType,
        vendorId: expVendorId ? Number(expVendorId) : undefined,
        checkNumber: expCheckNum.trim() || undefined,
        printLater: expPrintLater,
        memo: expMemo || undefined,
        lines: [{ accountId: expOffsetAcctId, amount: expAmount, memo: expMemo || undefined }],
      }, `bank-exp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      triggerShortcutNotice(`Posted ${expType} for ${expPayee} to GL`);
      setModalKind(null);
      setExpPayee('');
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to record check/expense');
    } finally {
      setBusy(false);
    }
  };

  const handleDepositSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!depPaymentAcctId) {
      setErrorMsg('Select a Payment Method before recording the deposit.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await commercialApi.recordDeposit({
        bankGlAccountId: depPaymentAcctId,
        txnDate: depDate,
        receivedFrom: depFrom || 'Cash / Customer Deposit',
        memo: depMemo || undefined,
        lines: [{ accountId: depSourceAcctId, amount: depAmount, memo: depMemo || undefined }],
      }, `bank-dep-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      triggerShortcutNotice(`Recorded Bank Deposit to GL`);
      setModalKind(null);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to record deposit');
    } finally {
      setBusy(false);
    }
  };

  const openCreateAccountModal = (defaultCat: 'cash' | 'bank' | 'mobile_money' | 'credit_card' = 'bank') => {
    setEditingBankAcct(null);
    setAcctCategory(defaultCat);
    setAcctName('');
    setAcctCode('');
    setAcctInstitution(
      defaultCat === 'cash' ? 'Cash Drawer' : defaultCat === 'mobile_money' ? 'Airtel Money / TNM Mpamba' : ''
    );
    setAcctMask('');
    setAcctOpeningBal('');
    setAcctOpeningDate(new Date().toISOString().slice(0, 10));
    setAcctDesc('');
    setAcctIsActive(true);
    setModalKind('account');
  };

  const openEditBankAccountModal = (b: ApiBankAccount) => {
    setEditingBankAcct(b);
    const cat =
      b.accountCategory === 'cash' || b.accountCategory === 'mobile_money' || b.accountCategory === 'credit_card'
        ? b.accountCategory
        : 'bank';
    setAcctCategory(cat);
    setAcctName(b.accountName);
    setAcctCode(b.accountCode || '');
    setAcctInstitution(b.institutionName || '');
    setAcctMask(b.accountMask || '');
    setAcctOpeningBal('');
    setAcctDesc(b.description || '');
    setAcctIsActive(b.isActive ?? true);
    setModalKind('account');
  };

  const handleSaveBankAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      if (editingBankAcct) {
        await commercialApi.updateBankAccount(editingBankAcct.id, {
          accountName: acctName.trim(),
          accountCode: acctCode.trim() || null,
          category: acctCategory,
          institutionName: acctInstitution.trim() || undefined,
          accountMask: acctMask.trim() || undefined,
          description: acctDesc.trim() || null,
          isActive: acctIsActive,
        });
        triggerShortcutNotice(`Updated financial account ${acctName.trim()}`);
      } else {
        const created = await commercialApi.linkBankAccount({
          accountName: acctName.trim(),
          accountCode: acctCode.trim() || null,
          category: acctCategory,
          institutionName: acctInstitution.trim() || undefined,
          accountMask: acctMask.trim() || undefined,
          openingBalance: acctOpeningBal.trim() ? acctOpeningBal : undefined,
          openingBalanceDate: acctOpeningDate || undefined,
          description: acctDesc.trim() || undefined,
        });
        triggerShortcutNotice(`Created financial account ${created.accountCode} · ${created.accountName}`);
        setSelectedGlAccountId(created.glAccountId);
      }
      setModalKind(null);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to save financial account');
    } finally {
      setBusy(false);
    }
  };

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!xferFromAcctId || !xferToAcctId || xferFromAcctId === xferToAcctId) {
      setErrorMsg('Select different source and destination Payment Methods.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await commercialApi.recordTransfer({
        fromAccountId: xferFromAcctId,
        toAccountId: xferToAcctId,
        amount: xferAmount,
        txnDate: xferDate,
        referenceNumber: xferRefNum.trim() || undefined,
        memo: xferMemo || undefined,
        feeAmount: xferFeeAmount && Number(xferFeeAmount) > 0 ? xferFeeAmount : undefined,
        feeAccountId: xferFeeAmount && Number(xferFeeAmount) > 0 ? (xferFeeAcctId || undefined) : undefined,
      }, `bank-xfer-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      triggerShortcutNotice('Funds transfer posted to GL');
      setModalKind(null);
      setXferFeeAmount('');
      setXferRefNum('');
      setXferMemo('');
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Transfer failed');
    } finally {
      setBusy(false);
    }
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await commercialApi.importBankStatement({
        bankGlAccountId: selectedGlAccountId,
        rawText: importText,
        autoApplyRules: importAutoApply,
      });
      triggerShortcutNotice(
        `Imported ${res.importedCount} transaction(s), skipped ${res.skippedDuplicates} duplicate(s), auto-posted ${res.autoPostedCount}`
      );
      setModalKind(null);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Import failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      await commercialApi.createBankRule({
        name: ruleName,
        matchField: ruleField,
        matchPattern: rulePattern,
        targetAccountId: ruleTargetAcctId,
      });
      setRuleName('');
      setRulePattern('');
      triggerShortcutNotice('Created bank categorization rule');
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Rule creation failed');
    } finally {
      setBusy(false);
    }
  };

  const visibleBankAccounts = bankAccounts.filter(b => {
    if (categoryTab === 'all') return true;
    if (categoryTab === 'bank') return b.accountCategory === 'bank' || b.accountCategory === 'clearing';
    return b.accountCategory === categoryTab;
  });

  const selectedBankAcct = bankAccounts.find(b => b.glAccountId === selectedGlAccountId) || null;

  const categoryBadge = (b: ApiBankAccount) => {
    if (b.accountCategory === 'cash') return { label: 'Cash', tone: 'success' as const, Icon: Banknote };
    if (b.accountCategory === 'mobile_money') return { label: 'Mobile Money', tone: 'info' as const, Icon: Smartphone };
    if (b.accountCategory === 'credit_card') return { label: 'Credit Card', tone: 'warning' as const, Icon: CreditCard };
    if (b.accountCategory === 'clearing') return { label: 'Clearing', tone: 'neutral' as const, Icon: Wallet };
    return { label: 'Bank', tone: 'info' as const, Icon: Landmark };
  };

  return (
    <PageShell>
      <PageHeader
        title="Financial Accounts, Cash & Banking"
        subtitle="Manage Cash, Bank, Mobile Money wallets, and Credit Card accounts with double-entry GL posting, transfers, statements & reconciliation."
        icon={<Wallet className="w-5 h-5" strokeWidth={1.75} />}
        actions={
          <>
            {canWrite && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => openCreateAccountModal(categoryTab === 'all' ? 'bank' : categoryTab)}
                  icon={<Plus className="w-3.5 h-3.5" />}
                >
                  Add Financial Account
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setModalKind('rules')}
                  icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
                >
                  Rules ({rules.length})
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setModalKind('import')}
                  icon={<Upload className="w-3.5 h-3.5" />}
                >
                  Import CSV/OFX
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setXferFromAcctId(0);
                    setXferToAcctId(0);
                    setModalKind('transfer');
                  }}
                  icon={<ArrowLeftRight className="w-3.5 h-3.5" />}
                >
                  Transfer Funds
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setDepPaymentAcctId(0);
                    setModalKind('deposit');
                  }}
                  icon={<Plus className="w-3.5 h-3.5" />}
                >
                  Deposit
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setExpPaymentAcctId(0);
                    setModalKind('expense');
                  }}
                  icon={<CreditCard className="w-3.5 h-3.5" />}
                >
                  Record Payment / Check
                </Button>
              </>
            )}
            <Button
              variant="emerald"
              size="sm"
              onClick={() => setCurrentView('reconciliation')}
              icon={<Scale className="w-3.5 h-3.5" />}
            >
              Reconcile
            </Button>
          </>
        }
      />

      {errorMsg && (
        <InlineAlert tone="error" onDismiss={() => setErrorMsg(null)}>
          {errorMsg}
        </InlineAlert>
      )}

      {/* Consolidated Category Balance Totals */}
      {summary && (
        <div className="grid grid-cols-1 min-[600px]:grid-cols-2 min-[1000px]:grid-cols-4 gap-4">
          <button
            type="button"
            onClick={() => setCategoryTab(prev => (prev === 'cash' ? 'all' : 'cash'))}
            className={`surface p-4 text-left transition-all ${categoryTab === 'cash' ? 'ring-1 ring-emerald-500 border-emerald-500' : 'hover:bg-slate-50 dark:hover:bg-white/[0.03]'}`}
          >
            <div className="flex items-center justify-between text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <span>Cash Accounts</span>
              <Banknote className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            <div className="font-mono text-lg font-bold text-slate-900 dark:text-white mt-1.5 tabular-nums">
              {formatCurrency(summary.totalCash, currency)}
            </div>
            <div className="text-2xs text-slate-500 mt-1">
              {bankAccounts.filter(b => b.accountCategory === 'cash').length} account(s)
            </div>
          </button>

          <button
            type="button"
            onClick={() => setCategoryTab(prev => (prev === 'bank' ? 'all' : 'bank'))}
            className={`surface p-4 text-left transition-all ${categoryTab === 'bank' ? 'ring-1 ring-brand-500 border-brand-500' : 'hover:bg-slate-50 dark:hover:bg-white/[0.03]'}`}
          >
            <div className="flex items-center justify-between text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <span>Bank Accounts</span>
              <Landmark className="w-4 h-4 text-brand-600 dark:text-brand-400" />
            </div>
            <div className="font-mono text-lg font-bold text-slate-900 dark:text-white mt-1.5 tabular-nums">
              {formatCurrency(summary.totalBank, currency)}
            </div>
            <div className="text-2xs text-slate-500 mt-1">
              {bankAccounts.filter(b => b.accountCategory === 'bank').length} bank account(s)
            </div>
          </button>

          <button
            type="button"
            onClick={() => setCategoryTab(prev => (prev === 'mobile_money' ? 'all' : 'mobile_money'))}
            className={`surface p-4 text-left transition-all ${categoryTab === 'mobile_money' ? 'ring-1 ring-sky-500 border-sky-500' : 'hover:bg-slate-50 dark:hover:bg-white/[0.03]'}`}
          >
            <div className="flex items-center justify-between text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <span>Mobile Money Wallets</span>
              <Smartphone className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            </div>
            <div className="font-mono text-lg font-bold text-slate-900 dark:text-white mt-1.5 tabular-nums">
              {formatCurrency(summary.totalMobileMoney, currency)}
            </div>
            <div className="text-2xs text-slate-500 mt-1">
              {bankAccounts.filter(b => b.accountCategory === 'mobile_money').length} wallet(s)
            </div>
          </button>

          <button
            type="button"
            onClick={() => setCategoryTab('all')}
            className="surface p-4 text-left bg-slate-50/60 dark:bg-white/[0.02] hover:bg-slate-100/60 dark:hover:bg-white/[0.04] transition-all"
          >
            <div className="flex items-center justify-between text-2xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <span>Total Business Funds</span>
              <Wallet className="w-4 h-4 text-slate-700 dark:text-slate-300" />
            </div>
            <div className="font-mono text-lg font-bold text-emerald-700 dark:text-emerald-400 mt-1.5 tabular-nums">
              {formatCurrency(summary.totalBusinessFunds, currency)}
            </div>
            <div className="text-2xs text-slate-500 mt-1 font-mono tabular-nums">
              Net Liquid: {formatCurrency(summary.netLiquidFunds, currency)}
            </div>
          </button>
        </div>
      )}

      {/* Category Filter Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200 dark:border-white/[0.08] rounded-lg text-xs font-medium">
          {(
            [
              { id: 'all', label: `All Accounts (${bankAccounts.length})` },
              { id: 'cash', label: `Cash (${bankAccounts.filter(b => b.accountCategory === 'cash').length})` },
              { id: 'bank', label: `Bank (${bankAccounts.filter(b => b.accountCategory === 'bank' || b.accountCategory === 'clearing').length})` },
              { id: 'mobile_money', label: `Mobile Money (${bankAccounts.filter(b => b.accountCategory === 'mobile_money').length})` },
              { id: 'credit_card', label: `Credit Card (${bankAccounts.filter(b => b.accountCategory === 'credit_card').length})` },
            ] as const
          ).map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategoryTab(tab.id)}
              className={`px-3 py-1.5 rounded-md whitespace-nowrap transition-colors ${
                categoryTab === tab.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-semibold shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {selectedBankAcct && (
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200 dark:border-white/[0.08] rounded-lg text-xs font-medium">
            <button
              type="button"
              onClick={() => setViewMode('register')}
              className={`px-3 py-1.5 rounded-md inline-flex items-center gap-1.5 transition-colors ${
                viewMode === 'register'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-semibold shadow-xs'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <CreditCard className="w-3.5 h-3.5" />
              Account Register
            </button>
            <button
              type="button"
              onClick={() => setViewMode('statement')}
              className={`px-3 py-1.5 rounded-md inline-flex items-center gap-1.5 transition-colors ${
                viewMode === 'statement'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-semibold shadow-xs'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              Account Statement
            </button>
          </div>
        )}
      </div>

      {/* Financial Account Cards Grid */}
      <div className="grid grid-cols-1 min-[600px]:grid-cols-2 min-[900px]:grid-cols-3 gap-3.5">
        {visibleBankAccounts.map(b => {
          const isSelected = b.glAccountId === selectedGlAccountId;
          const badge = categoryBadge(b);
          const CatIcon = badge.Icon;
          const balanceNum = Number(b.glBalance || 0);
          const iconTileClass =
            b.accountCategory === 'cash'
              ? 'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
              : b.accountCategory === 'mobile_money'
                ? 'bg-sky-500/10 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300'
                : b.accountCategory === 'credit_card'
                  ? 'bg-amber-500/10 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                  : b.accountCategory === 'clearing'
                    ? 'bg-slate-500/10 text-slate-600 dark:bg-slate-500/15 dark:text-slate-300'
                    : 'bg-brand-500/10 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300';
          const rawDesc = String(b.description || '').trim();
          const categoryLabel = FINANCIAL_CATEGORY_LABELS[b.accountCategory] || badge.label;
          const hasDistinctDesc =
            Boolean(rawDesc) && rawDesc.toLowerCase() !== categoryLabel.toLowerCase();
          const footerLeft =
            b.accountCategory === 'bank' && b.nextCheckNumber != null
              ? `Next Check #${b.nextCheckNumber}`
              : hasDistinctDesc
                ? rawDesc
                : isSelected
                  ? 'Viewing register'
                  : 'Click to open register';

          return (
            <div
              key={b.id}
              role="button"
              tabIndex={0}
              onClick={() => setSelectedGlAccountId(b.glAccountId)}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelectedGlAccountId(b.glAccountId);
                }
              }}
              className={`surface group relative flex flex-col justify-between p-4 text-left transition-all cursor-pointer ${
                isSelected
                  ? 'border-brand-600 bg-brand-50/45 dark:border-brand-500 dark:bg-brand-500/10 ring-1 ring-brand-600/35 shadow-sm'
                  : 'hover:border-slate-300 hover:bg-slate-50/70 dark:hover:border-white/15 dark:hover:bg-white/[0.03]'
              }`}
            >
              {/* Top row: Icon + Account Name & Institution + Category Badge + Edit */}
              <div className="flex items-start justify-between gap-2.5">
                <div className="flex items-start gap-2.5 min-w-0">
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${iconTileClass}`}
                  >
                    <CatIcon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-900 dark:text-white leading-tight">
                      {b.accountName}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="font-mono font-medium text-slate-600 dark:text-slate-300">
                        {b.accountCode}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{b.institutionName}</span>
                      {b.accountMask && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.2 font-mono text-[10px] font-semibold text-slate-600 dark:bg-white/[0.07] dark:text-slate-300">
                          {b.accountMask}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                  {canWrite && (
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation();
                        openEditBankAccountModal(b);
                      }}
                      title={`Edit ${b.accountName}`}
                      aria-label={`Edit ${b.accountName}`}
                      className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Balance */}
              <div className="mt-3.5 flex items-baseline justify-between gap-2">
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                    GL Balance
                  </div>
                  <div
                    className={`mt-0.5 font-mono text-xl font-bold tabular-nums tracking-tight ${
                      balanceNum < 0
                        ? 'text-rose-600 dark:text-rose-400'
                        : balanceNum === 0
                          ? 'text-slate-500 dark:text-slate-400'
                          : 'text-slate-900 dark:text-white'
                    }`}
                  >
                    {formatCurrency(b.glBalance, currency)}
                  </div>
                </div>
                {isSelected && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-brand-600/10 px-2 py-0.5 text-[10px] font-semibold text-brand-700 dark:bg-brand-400/15 dark:text-brand-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-brand-600 dark:bg-brand-400" />
                    Active
                  </span>
                )}
              </div>

              {/* Footer metadata */}
              <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] text-slate-500 dark:border-white/[0.06] dark:text-slate-400">
                <span className="truncate font-medium">{footerLeft}</span>
                {b.pendingImportCount > 0 && (
                  <StatusBadge tone="warning">
                    {b.pendingImportCount} Pending
                  </StatusBadge>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Print Checks Queue Banner */}
      {canWrite && printQueueChecks.length > 0 && (
        <InlineAlert
          tone="info"
          action={
            <Button
              variant="primary"
              size="sm"
              onClick={async () => {
                await commercialApi.markChecksPrinted(printQueueChecks.map(c => c.id));
                triggerShortcutNotice(`Marked ${printQueueChecks.length} check(s) as printed`);
                await loadData();
              }}
            >
              Mark Queue Printed
            </Button>
          }
        >
          <span className="inline-flex items-center gap-2 font-semibold">
            <Printer className="w-4 h-4 shrink-0" />
            <span>{printQueueChecks.length} check(s) queued for printing ({printQueueChecks.map(c => c.checkNumber || c.refNumber).join(', ')})</span>
          </span>
        </InlineAlert>
      )}

      {/* Pending Imported Feed Items Review */}
      {canWrite && pendingFeedItems.length > 0 && (
        <div className="surface border-amber-300 dark:border-amber-500/30 overflow-hidden">
          <div className="surface-header bg-amber-50/80 dark:bg-amber-500/10 text-xs font-semibold text-amber-900 dark:text-amber-200">
            Imported Bank Feed — For Review ({pendingFeedItems.length})
          </div>
          <div className="divide-y divide-slate-200 dark:divide-white/[0.06] text-xs">
            {pendingFeedItems.map(item => {
              const targetAcct = catSelection[item.id] ?? item.offsetAccountId ?? expOffsetAcctId;
              return (
                <div key={item.id} className="p-3.5 flex flex-col min-[900px]:flex-row min-[900px]:items-center min-[900px]:justify-between gap-3">
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-white">{item.payee}</div>
                    <div className="text-2xs text-slate-500 dark:text-slate-400 font-mono">{item.date} · {item.memo || 'Imported feed item'}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`font-mono font-bold tabular-nums ${item.amount >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                      {formatCurrency(item.amount, currency)}
                    </span>
                    <select
                      value={targetAcct}
                      onChange={e => setCatSelection(prev => ({ ...prev, [item.id]: Number(e.target.value) }))}
                      className="app-input w-full min-[600px]:!w-auto !py-1.5 text-xs"
                    >
                      {accounts.filter(a => a.is_active).map(a => (
                        <option key={a.id} value={a.id}>{a.code} - {a.name}</option>
                      ))}
                    </select>
                    <Button
                      variant="emerald"
                      size="sm"
                      onClick={async () => {
                        try {
                          await commercialApi.categorizeFeedTxn(item.id, { offsetAccountId: targetAcct });
                          triggerShortcutNotice(`Categorized & posted ${item.payee} to GL`);
                          await loadData();
                        } catch (err: any) {
                          setErrorMsg(err?.message);
                        }
                      }}
                    >
                      Add to Register
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={async () => {
                        try {
                          await commercialApi.dismissDuplicateBankTransaction(item.id);
                          triggerShortcutNotice(`Dismissed ${item.payee}`);
                          await loadData();
                        } catch (err: any) {
                          setErrorMsg(err?.message);
                        }
                      }}
                    >
                      Dismiss
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {viewMode === 'statement' && selectedBankAcct ? (
        <div className="surface overflow-hidden">
          <div className="surface-header flex-wrap gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div>
                <div className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <span>{selectedBankAcct.accountCode} · {selectedBankAcct.accountName}</span>
                  <StatusBadge tone={statement?.isReconciledToGl === false ? 'warning' : 'success'}>
                    {statement?.isReconciledToGl === false ? 'GL Differs' : 'GL Tied Out'}
                  </StatusBadge>
                </div>
                <div className="text-2xs text-slate-500 dark:text-slate-400">
                  {FINANCIAL_CATEGORY_LABELS[selectedBankAcct.accountCategory] || 'Financial Account'} · {selectedBankAcct.institutionName}
                  {selectedBankAcct.accountMask ? ` (${selectedBankAcct.accountMask})` : ''}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <input
                type="date"
                value={stmtStartDate}
                onChange={e => setStmtStartDate(e.target.value)}
                aria-label="Statement start date"
                className="app-input !w-auto app-input-mono !py-1.5"
              />
              <span className="text-slate-400">to</span>
              <input
                type="date"
                value={stmtEndDate}
                onChange={e => setStmtEndDate(e.target.value)}
                aria-label="Statement end date"
                className="app-input !w-auto app-input-mono !py-1.5"
              />
              <Button
                variant="secondary"
                size="sm"
                icon={<Download className="w-3.5 h-3.5" />}
                disabled={!statement}
                onClick={() => {
                  if (!statement) return;
                  downloadSafeCsv(
                    `statement-${selectedBankAcct.accountCode || selectedBankAcct.glAccountId}-${stmtStartDate}-to-${stmtEndDate}.csv`,
                    ['Date', 'Reference', 'Payee / Description', 'Offset Account', 'Inflow', 'Outflow', 'Running Balance', 'Cleared'],
                    (statement.entries ?? []).map(e => [
                      e.date,
                      e.refNumber || e.type,
                      e.payee,
                      e.offsetAccountName || '',
                      e.inflow.toFixed(2),
                      e.outflow.toFixed(2),
                      e.runningBalance.toFixed(2),
                      e.cleared ? 'Yes' : 'No',
                    ])
                  );
                }}
              >
                Export CSV
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={<Printer className="w-3.5 h-3.5" />}
                onClick={() => window.print()}
              >
                Print
              </Button>
            </div>
          </div>

          {stmtLoading ? (
            <div className="px-4 py-10 text-center text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
              Loading account statement...
            </div>
          ) : statement ? (
            <div className="p-4 space-y-4">
              <div className="grid grid-cols-2 min-[900px]:grid-cols-4 gap-3 text-xs">
                <div className="rounded-lg border border-slate-200 dark:border-white/[0.08] p-3">
                  <div className="text-2xs uppercase text-slate-500">Opening Balance</div>
                  <div className="font-mono font-bold text-sm mt-1 tabular-nums text-slate-900 dark:text-white">
                    {formatCurrency(statement.openingBalance, currency)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-white/[0.08] p-3">
                  <div className="text-2xs uppercase text-slate-500">Total Inflows</div>
                  <div className="font-mono font-bold text-sm mt-1 tabular-nums text-emerald-700 dark:text-emerald-400">
                    +{formatCurrency(statement.totalInflows, currency)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-white/[0.08] p-3">
                  <div className="text-2xs uppercase text-slate-500">Total Outflows</div>
                  <div className="font-mono font-bold text-sm mt-1 tabular-nums text-rose-700 dark:text-rose-400">
                    -{formatCurrency(statement.totalOutflows, currency)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-white/[0.08] p-3 bg-slate-50/70 dark:bg-white/[0.03]">
                  <div className="text-2xs uppercase text-slate-500">Closing Balance</div>
                  <div className="font-mono font-bold text-sm mt-1 tabular-nums text-slate-900 dark:text-white">
                    {formatCurrency(statement.closingBalance, currency)}
                  </div>
                  <div className="text-2xs text-slate-500 mt-0.5 font-mono tabular-nums">
                    GL: {formatCurrency(statement.glBalance, currency)}
                  </div>
                </div>
              </div>

              {isCompactCardLayout ? (
                (statement.entries ?? []).length === 0 ? (
                  <div className="px-4 py-8 text-center font-sans text-xs text-slate-400">
                    No posted transactions between {stmtStartDate} and {stmtEndDate}.
                  </div>
                ) : (
                  <div className="compact-txn-list">
                    {(statement.entries ?? []).map(entry => {
                      const statusTone: CompactStatusTone = entry.reconciliationId
                        ? 'paid'
                        : entry.cleared
                          ? 'info'
                          : 'neutral';
                      const statusLabel = entry.reconciliationId ? 'Reconciled' : entry.cleared ? 'Cleared' : 'Posted';
                      return (
                        <CompactTransactionCard
                          key={entry.id}
                          recordId={`statement-${entry.id}`}
                          primaryId={entry.refNumber || entry.type}
                          badge={<CompactStatusPill tone={statusTone}>{statusLabel}</CompactStatusPill>}
                          amount={formatCurrency(entry.runningBalance, currency)}
                          subtitle={entry.payee}
                          meta={
                            <CompactTxnMeta
                              items={[
                                formatCompactTxnDate(entry.date),
                                entry.offsetAccountName || entry.category || null,
                                entry.inflow > 0
                                  ? `Inflow +${formatCurrency(entry.inflow, currency)}`
                                  : entry.outflow > 0
                                    ? `Outflow -${formatCurrency(entry.outflow, currency)}`
                                    : null,
                                entry.memo || null,
                              ]}
                            />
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
                      <th>Date</th>
                      <th>Reference</th>
                      <th>Payee / Description</th>
                      <th>Offset Account</th>
                      <th className="text-right">Inflow</th>
                      <th className="text-right">Outflow</th>
                      <th className="text-right">Running Balance</th>
                      <th className="text-center">Status</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono">
                    {(statement.entries ?? []).length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-8 text-center font-sans text-slate-400">
                          No posted transactions between {stmtStartDate} and {stmtEndDate}.
                        </td>
                      </tr>
                    ) : (
                      (statement.entries ?? []).map(entry => (
                        <tr key={entry.id}>
                          <td className="whitespace-nowrap">{entry.date}</td>
                          <td className="whitespace-nowrap text-slate-500">{entry.refNumber || entry.type}</td>
                          <td className="font-sans">
                            <div className="font-semibold text-slate-900 dark:text-white">{entry.payee}</div>
                            {entry.memo && <div className="text-2xs text-slate-500">{entry.memo}</div>}
                          </td>
                          <td className="font-sans text-slate-600 dark:text-slate-300">{entry.offsetAccountName || entry.category || '—'}</td>
                          <td className="text-right tabular-nums text-emerald-700 dark:text-emerald-400">
                            {entry.inflow > 0 ? `+${formatCurrency(entry.inflow, currency)}` : '—'}
                          </td>
                          <td className="text-right tabular-nums text-rose-700 dark:text-rose-400">
                            {entry.outflow > 0 ? `-${formatCurrency(entry.outflow, currency)}` : '—'}
                          </td>
                          <td className="text-right font-bold tabular-nums">{formatCurrency(entry.runningBalance, currency)}</td>
                          <td className="text-center font-sans">
                            {entry.reconciliationId ? (
                              <StatusBadge tone="success">Reconciled</StatusBadge>
                            ) : entry.cleared ? (
                              <StatusBadge tone="info">Cleared</StatusBadge>
                            ) : (
                              <StatusBadge tone="neutral">Posted</StatusBadge>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              )}
            </div>
          ) : null}
        </div>
      ) : (
        <>
          {/* Search and Filters */}
          <div className="surface p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 w-full min-[900px]:w-auto">
              <div className="relative w-full min-[600px]:w-72">
                <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Search payee, check #, category..."
                  className="app-input !pl-9 text-xs"
                />
              </div>
              <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100/80 dark:bg-white/[0.04] border border-slate-200 dark:border-white/[0.08] rounded-lg text-xs font-medium max-w-full">
                {(['all', 'cleared', 'uncleared', 'pending_import'] as const).map(mode => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setClearedFilter(mode)}
                    className={`px-2.5 py-1 rounded-md capitalize whitespace-nowrap shrink-0 transition-colors ${
                      clearedFilter === mode
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-semibold shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {mode === 'pending_import' ? 'Pending Feed' : mode}
                  </button>
                ))}
              </div>
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">{visibleTxs.length} of {transactions.length} Transactions</div>
          </div>

          {/* Register Table */}
          <ContentReveal
            loading={loading && transactions.length === 0}
            fallback={
              <div className="surface px-4 py-10 text-center font-sans text-slate-500 dark:text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
                Loading register...
              </div>
            }
            revealKey="bank-register-table"
          >
            <BankRegisterTable
              transactions={visibleTxs}
              allTransactions={transactions}
              currency={currency}
              tableDensity={tableDensity}
              authenticated={authenticated}
              permissions={permissions}
              role={activeCompany?.role || null}
              companyId={activeCompany?.id ?? null}
              canWrite={canWrite}
              onSelectBankAccount={(gl) => setSelectedGlAccountId(gl)}
              onOpenGlAccount={() => setCurrentView('accounts')}
              reload={loadData}
              notify={(m, t) => triggerShortcutNotice(m, t)}
            />
          </ContentReveal>
        </>
      )}

      {/* EXPENSE / CHECK MODAL */}
      <ModalShell open={modalKind === 'expense'} onClose={() => setModalKind(null)} size="lg">
        <ModalHeader
          title="Record Check, Expense, or Card Charge"
          icon={<CreditCard className="w-4 h-4" strokeWidth={1.75} />}
          tone="brand"
          onClose={() => setModalKind(null)}
        />
        <form id="bank-expense-form" onSubmit={handleExpenseSubmit}>
          <ModalBody>
            <FormField label="Payment Method" required>
              <FinancialAccountSelector
                value={expPaymentAcctId || ''}
                onChange={val => setExpPaymentAcctId(Number(val) || 0)}
                accounts={bankAccounts}
                includeCreditCard
                currency={currency}
                ariaLabel="Payment Method"
                required
              />
            </FormField>
            <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3 text-xs">
              <FormField label="Type">
                <select value={expType} onChange={e => setExpType(e.target.value as any)} className="app-input">
                  <option value="Check">Check</option>
                  <option value="Debit">Expense / Debit</option>
                  <option value="Credit Card Charge">Credit Card Charge</option>
                  <option value="Fee">Bank Fee</option>
                </select>
              </FormField>
              <FormField label="Date">
                <input type="date" value={expDate} onChange={e => setExpDate(e.target.value)} className="app-input app-input-mono" />
              </FormField>
            </div>
            <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3 text-xs">
              <FormField label="Payee" required>
                <input type="text" value={expPayee} onChange={e => setExpPayee(e.target.value)} placeholder="Payee name" className="app-input" required />
              </FormField>
              <FormField label="Vendor (Optional)">
                <select
                  value={expVendorId}
                  onChange={e => {
                    setExpVendorId(e.target.value);
                    const v = vendors.find(x => String(x.id) === e.target.value);
                    if (v && !expPayee) setExpPayee(v.companyName);
                  }}
                  className="app-input"
                >
                  <option value="">Non-vendor payee</option>
                  {vendors.map(v => <option key={v.id} value={v.id}>{v.companyName}</option>)}
                </select>
              </FormField>
            </div>
            <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3 text-xs">
              <FormField label="Expense / Asset Account">
                <select value={expOffsetAcctId} onChange={e => setExpOffsetAcctId(Number(e.target.value))} className="app-input">
                  {accounts.filter(a => a.is_active).map(a => <option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}
                </select>
              </FormField>
              <FormField label="Amount" required>
                <input type="number" step="0.01" value={expAmount} onChange={e => setExpAmount(e.target.value)} className="app-input app-input-mono font-bold" required />
              </FormField>
            </div>
            {expType === 'Check' && (
              <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3 items-center text-xs">
                <FormField label="Check # (Auto if blank)">
                  <input type="text" value={expCheckNum} onChange={e => setExpCheckNum(e.target.value)} className="app-input app-input-mono" />
                </FormField>
                <label className="inline-flex items-center gap-2 min-[600px]:pt-5 cursor-pointer text-slate-700 dark:text-slate-200">
                  <input type="checkbox" checked={expPrintLater} onChange={e => setExpPrintLater(e.target.checked)} />
                  <span>Queue check for printing</span>
                </label>
              </div>
            )}
            <FormField label="Memo">
              <input type="text" value={expMemo} onChange={e => setExpMemo(e.target.value)} className="app-input" />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setModalKind(null)}
            form="bank-expense-form"
            submitLabel="Post to GL"
            busy={busy}
            disabled={!expPaymentAcctId}
            tone="brand"
          />
        </form>
      </ModalShell>

      {/* DEPOSIT MODAL */}
      <ModalShell open={modalKind === 'deposit'} onClose={() => setModalKind(null)} size="md">
        <ModalHeader
          title="Record Bank Deposit"
          icon={<Plus className="w-4 h-4" strokeWidth={1.75} />}
          tone="emerald"
          onClose={() => setModalKind(null)}
        />
        <form id="bank-deposit-form" onSubmit={handleDepositSubmit}>
          <ModalBody>
            <FormField label="Payment Method" required>
              <FinancialAccountSelector
                value={depPaymentAcctId || ''}
                onChange={val => setDepPaymentAcctId(Number(val) || 0)}
                accounts={bankAccounts}
                includeCreditCard
                currency={currency}
                ariaLabel="Payment Method"
                required
              />
            </FormField>
            <FormField label="Received From" required>
              <input type="text" value={depFrom} onChange={e => setDepFrom(e.target.value)} placeholder="Customer / Owner / Source" className="app-input" required />
            </FormField>
            <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3 text-xs">
              <FormField label="Date">
                <input type="date" value={depDate} onChange={e => setDepDate(e.target.value)} className="app-input app-input-mono" />
              </FormField>
              <FormField label="Amount" required>
                <input type="number" step="0.01" value={depAmount} onChange={e => setDepAmount(e.target.value)} className="app-input app-input-mono font-bold" required />
              </FormField>
            </div>
            <FormField label="From Account (Credit GL Account)">
              <select value={depSourceAcctId} onChange={e => setDepSourceAcctId(Number(e.target.value))} className="app-input">
                {accounts.filter(a => a.is_active).map(a => <option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}
              </select>
            </FormField>
            <FormField label="Memo">
              <input type="text" value={depMemo} onChange={e => setDepMemo(e.target.value)} className="app-input" />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setModalKind(null)}
            form="bank-deposit-form"
            submitLabel="Record Deposit"
            busy={busy}
            disabled={!depPaymentAcctId}
            tone="emerald"
          />
        </form>
      </ModalShell>

      {/* ADD / EDIT FINANCIAL ACCOUNT MODAL */}
      <ModalShell open={modalKind === 'account'} onClose={() => setModalKind(null)} size="md">
        <ModalHeader
          title={editingBankAcct ? `Edit Financial Account` : 'Add Financial Account'}
          subtitle="Creates or updates an account in the authoritative Chart of Accounts & Banking Register"
          icon={<Wallet className="w-4 h-4" strokeWidth={1.75} />}
          tone="brand"
          onClose={() => setModalKind(null)}
        />
        <form id="bank-account-form" onSubmit={handleSaveBankAccount}>
          <ModalBody>
            <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3 text-xs">
              <FormField label="Account Category" required>
                <select
                  value={acctCategory}
                  onChange={e => setAcctCategory(e.target.value as any)}
                  disabled={Boolean(editingBankAcct?.accountType === 'CreditCard')}
                  className="app-input"
                >
                  <option value="cash">Cash Account</option>
                  <option value="bank">Bank Account</option>
                  <option value="mobile_money">Mobile Money Wallet</option>
                  {(!editingBankAcct || editingBankAcct.accountType === 'CreditCard') && (
                    <option value="credit_card">Credit Card</option>
                  )}
                </select>
              </FormField>
              <FormField label="Account Code (Auto if blank)">
                <input
                  type="text"
                  value={acctCode}
                  onChange={e => setAcctCode(e.target.value)}
                  disabled={Boolean(editingBankAcct?.isControl)}
                  placeholder="e.g. 1025"
                  className="app-input app-input-mono"
                />
              </FormField>
            </div>
            <FormField label="Account Name" required>
              <input
                type="text"
                value={acctName}
                onChange={e => setAcctName(e.target.value)}
                placeholder={
                  acctCategory === 'cash'
                    ? 'e.g. Petty Cash Box'
                    : acctCategory === 'mobile_money'
                    ? 'e.g. Airtel Money Merchant'
                    : 'e.g. Standard Bank Payroll'
                }
                className="app-input"
                required
              />
            </FormField>
            <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3 text-xs">
              <FormField label={acctCategory === 'mobile_money' ? 'Provider / Network' : 'Institution / Location'}>
                <input
                  type="text"
                  value={acctInstitution}
                  onChange={e => setAcctInstitution(e.target.value)}
                  placeholder={
                    acctCategory === 'cash'
                      ? 'Cash Register'
                      : acctCategory === 'mobile_money'
                      ? 'Airtel / TNM'
                      : 'Bank Name'
                  }
                  className="app-input"
                />
              </FormField>
              <FormField label={acctCategory === 'mobile_money' ? 'Till / Phone / Wallet #' : 'Account Mask / #'}>
                <input
                  type="text"
                  value={acctMask}
                  onChange={e => setAcctMask(e.target.value)}
                  placeholder="e.g. •••• 4821"
                  className="app-input app-input-mono"
                />
              </FormField>
            </div>
            {!editingBankAcct && (
              <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3 text-xs">
                <FormField label={`Opening Balance (${currency})`}>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={acctOpeningBal}
                    onChange={e => setAcctOpeningBal(e.target.value)}
                    placeholder="0.00"
                    className="app-input app-input-mono font-bold"
                  />
                </FormField>
                <FormField label="Opening Date">
                  <input
                    type="date"
                    value={acctOpeningDate}
                    onChange={e => setAcctOpeningDate(e.target.value)}
                    className="app-input app-input-mono"
                  />
                </FormField>
              </div>
            )}
            <FormField label="Description / Notes">
              <input
                type="text"
                value={acctDesc}
                onChange={e => setAcctDesc(e.target.value)}
                placeholder="Optional account usage notes"
                className="app-input"
              />
            </FormField>
            {editingBankAcct && !editingBankAcct.isSystem && !editingBankAcct.isControl && (
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={acctIsActive}
                  onChange={e => setAcctIsActive(e.target.checked)}
                />
                <span>Account is active for receipts, payments, and transfers</span>
              </label>
            )}
          </ModalBody>
          <ModalFooter
            onCancel={() => setModalKind(null)}
            form="bank-account-form"
            submitLabel={editingBankAcct ? 'Save Changes' : 'Create Account'}
            busy={busy}
            tone="brand"
          />
        </form>
      </ModalShell>

      {/* TRANSFER MODAL */}
      <ModalShell open={modalKind === 'transfer'} onClose={() => setModalKind(null)} size="lg">
        <ModalHeader
          title="Transfer Funds Between Accounts"
          subtitle="Same-category & cross-category transfers (never posted as income or expense)"
          icon={<ArrowLeftRight className="w-4 h-4" strokeWidth={1.75} />}
          tone="brand"
          onClose={() => setModalKind(null)}
        />
        <form id="bank-transfer-form" onSubmit={handleTransferSubmit}>
          <ModalBody>
            <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3 text-xs">
              <FormField label="Payment Method (From)" required>
                <FinancialAccountSelector
                  value={xferFromAcctId || ''}
                  onChange={val => {
                    const id = Number(val) || 0;
                    setXferFromAcctId(id);
                    if (id && id === xferToAcctId) {
                      setXferToAcctId(0);
                    }
                  }}
                  accounts={bankAccounts}
                  includeCreditCard
                  includeUndeposited
                  currency={currency}
                  ariaLabel="Payment Method (From)"
                  required
                />
              </FormField>
              <FormField label="Payment Method (To)" required>
                <FinancialAccountSelector
                  value={xferToAcctId || ''}
                  onChange={val => setXferToAcctId(Number(val) || 0)}
                  accounts={bankAccounts}
                  includeCreditCard
                  includeUndeposited
                  excludeAccountIds={xferFromAcctId ? [xferFromAcctId] : []}
                  currency={currency}
                  ariaLabel="Payment Method (To)"
                  required
                />
              </FormField>
            </div>
            <div className="grid grid-cols-1 min-[600px]:grid-cols-3 gap-3 text-xs">
              <FormField label="Date" required>
                <input type="date" value={xferDate} onChange={e => setXferDate(e.target.value)} className="app-input app-input-mono" required />
              </FormField>
              <FormField label={`Transfer Amount (${currency})`} required>
                <input type="number" step="0.01" min="0.01" value={xferAmount} onChange={e => setXferAmount(e.target.value)} className="app-input app-input-mono font-bold" required />
              </FormField>
              <FormField label="Reference #">
                <input type="text" value={xferRefNum} onChange={e => setXferRefNum(e.target.value)} placeholder="Auto if blank" className="app-input app-input-mono" />
              </FormField>
            </div>
            <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3 text-xs">
              <FormField label={`Transfer Fee (${currency}, Optional)`}>
                <input type="number" step="0.01" min="0" value={xferFeeAmount} onChange={e => setXferFeeAmount(e.target.value)} placeholder="0.00" className="app-input app-input-mono" />
              </FormField>
              <FormField label="Fee Expense Account">
                <select
                  value={xferFeeAcctId}
                  onChange={e => setXferFeeAcctId(Number(e.target.value))}
                  disabled={!xferFeeAmount || Number(xferFeeAmount) <= 0}
                  className="app-input"
                >
                  {accounts.filter(a => a.is_active && (a.account_type === 'Expense' || a.account_type === 'OtherExpense')).map(a => (
                    <option key={a.id} value={a.id}>{a.code} - {a.name}</option>
                  ))}
                </select>
              </FormField>
            </div>
            <FormField label="Memo">
              <input type="text" value={xferMemo} onChange={e => setXferMemo(e.target.value)} placeholder="e.g. Deposit cash takings into Operating Bank" className="app-input" />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={() => setModalKind(null)}
            form="bank-transfer-form"
            submitLabel="Post Transfer"
            busy={busy}
            disabled={!xferFromAcctId || !xferToAcctId || xferFromAcctId === xferToAcctId}
            tone="brand"
          />
        </form>
      </ModalShell>

      {/* IMPORT CSV/OFX MODAL */}
      <ModalShell open={modalKind === 'import'} onClose={() => setModalKind(null)} size="xl">
        <ModalHeader
          title="Import Bank Statement (CSV or OFX)"
          icon={<Upload className="w-4 h-4" strokeWidth={1.75} />}
          tone="brand"
          onClose={() => setModalKind(null)}
        />
        <form id="bank-import-form" onSubmit={handleImportSubmit}>
          <ModalBody>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Paste CSV (<code className="font-mono">date,payee,amount,memo,fitid</code>) or raw OFX (<code className="font-mono">&lt;OFX&gt;...</code>). Duplicate FITIDs are automatically deduplicated.
            </p>
            <textarea
              rows={7}
              value={importText}
              onChange={e => setImportText(e.target.value)}
              className="app-input app-input-mono text-2xs"
              required
            />
            <label className="inline-flex items-center gap-2 cursor-pointer text-xs text-slate-700 dark:text-slate-200">
              <input type="checkbox" checked={importAutoApply} onChange={e => setImportAutoApply(e.target.checked)} />
              <span>Automatically post transactions matching Banking Rules</span>
            </label>
          </ModalBody>
          <ModalFooter
            onCancel={() => setModalKind(null)}
            form="bank-import-form"
            submitLabel="Run Import"
            busy={busy}
            tone="brand"
          />
        </form>
      </ModalShell>

      {/* BANKING RULES MODAL */}
      <ModalShell open={modalKind === 'rules'} onClose={() => setModalKind(null)} size="xl">
        <ModalHeader
          title="Auto-Categorization Banking Rules"
          icon={<SlidersHorizontal className="w-4 h-4" strokeWidth={1.75} />}
          tone="brand"
          onClose={() => setModalKind(null)}
        />
        <ModalBody>
          <div className="space-y-4 text-xs">
            <form onSubmit={handleCreateRule} className="surface grid grid-cols-1 min-[600px]:grid-cols-2 min-[900px]:grid-cols-4 gap-2 p-3">
              <input type="text" placeholder="Rule Name" value={ruleName} onChange={e => setRuleName(e.target.value)} className="app-input" required />
              <select value={ruleField} onChange={e => setRuleField(e.target.value as any)} className="app-input">
                <option value="payee">Payee contains</option>
                <option value="memo">Memo contains</option>
                <option value="amount">Exact amount</option>
              </select>
              <input type="text" placeholder="Pattern (e.g. ZESCO)" value={rulePattern} onChange={e => setRulePattern(e.target.value)} className="app-input" required />
              <div className="flex flex-col min-[600px]:flex-row gap-1.5">
                <select value={ruleTargetAcctId} onChange={e => setRuleTargetAcctId(Number(e.target.value))} className="app-input">
                  {accounts.filter(a => a.is_active).map(a => <option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}
                </select>
                <Button type="submit" variant="primary" size="sm" loading={busy} className="w-full min-[600px]:w-auto">Add</Button>
              </div>
            </form>
            <div className="surface divide-y divide-slate-200 dark:divide-white/[0.06] overflow-hidden">
              {rules.length === 0 ? (
                <div className="p-4 text-center text-slate-400">No rules created yet.</div>
              ) : (
                rules.map(r => (
                  <div key={r.id} className="p-3 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-white">{r.name}</div>
                      <div className="text-2xs text-slate-500 dark:text-slate-400">When {r.matchField} matches "{r.matchPattern}" → {r.targetAccountName}</div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={async () => {
                        await commercialApi.deleteBankRule(r.id);
                        await loadData();
                      }}
                      className="!text-rose-600 hover:!bg-rose-50 dark:hover:!bg-rose-500/15"
                      icon={<Trash2 className="w-4 h-4" />}
                      aria-label={`Delete rule ${r.name}`}
                    >
                      Delete
                    </Button>
                  </div>
                ))
              )}
            </div>
          </div>
        </ModalBody>
        <div className="flex shrink-0 items-center justify-end border-t border-slate-200/70 bg-slate-50/60 px-5 py-3.5 dark:border-white/[0.06] dark:bg-white/[0.02]">
          <Button variant="secondary" onClick={() => setModalKind(null)}>Close</Button>
        </div>
      </ModalShell>
      <div className="mt-4">
        <AiAssistPanel
          title="Prime Intelligence — Banking & Cash"
          moduleName="banking"
          entityType={selectedGlAccountId > 0 ? 'bank_account' : undefined}
          entityId={selectedGlAccountId > 0 ? selectedGlAccountId : undefined}
          context={selectedGlAccountId > 0 ? `Bank GL Account #${selectedGlAccountId}` : 'Banking & Cash Management Workspace'}
          suggestions={[
            'Forecast short-term cash position from AR and AP',
            'Compare bank balance against upcoming supplier obligations',
            'Flag unreconciled cash movements and anomalies',
          ]}
        />
      </div>
    </PageShell>
  );
};
