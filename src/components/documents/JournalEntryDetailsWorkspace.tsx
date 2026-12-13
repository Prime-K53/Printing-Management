import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Calendar,
  Lock,
  Printer,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { navigateByRecordReference } from '../../services/recordNavigation';
import { TransactionAuditTimeline } from '../../transaction-interaction';
import { printVerifiedBackendDocument } from '../../pdf/verifiedPrint';
import { appDialog } from '../../design-system';
import {
  Button,
  InlineAlert,
  StatusBadge,
  Tabs,
  type TabOption,
} from '../common/ui';
import {
  WorkspaceAttachmentsCard,
  WorkspaceErrorState,
  WorkspaceKpiTile,
  WorkspaceLoadingState,
  WorkspaceRelatedTree,
  WorkspaceSpecRow,
  docStatusTone,
  fmtDate,
  fmtDateTime,
  humanizeStatus,
  type RelatedDocNode,
} from './DocumentWorkspaceParts';

export interface JournalEntryDetailsWorkspaceProps {
  workspace: any | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onReverse?: (journalId: number) => void;
  onOpenJournalById?: (journalId: number) => void;
}

type JeTabId = 'lines' | 'related' | 'attachments' | 'activity';

export const JournalEntryDetailsWorkspace: React.FC<JournalEntryDetailsWorkspaceProps> = ({
  workspace,
  loading,
  error,
  onBack,
  onRefresh,
  onReverse,
  onOpenJournalById,
}) => {
  const { companyProfile, setCurrentView } = useAccounting();
  const [activeTab, setActiveTab] = useState<JeTabId>('lines');

  const fmtMoney = (v: string | number | null | undefined) =>
    formatCurrency(Number(v ?? 0), companyProfile.currency);

  const relatedNodes = useMemo<RelatedDocNode[]>(() => {
    if (!workspace?.journal) return [];
    const j = workspace.journal;
    const nodes: RelatedDocNode[] = [];
    if (j.sourceRef || j.sourceType) {
      const refNum = j.sourceRef || (j.sourceId ? `${j.sourceType}#${j.sourceId}` : j.sourceType);
      nodes.push({
        id: `src-${j.sourceType}-${j.sourceId ?? '0'}`,
        type: `Source (${humanizeStatus(j.sourceKind || j.sourceType)})`,
        number: String(refNum),
        onClick:
          j.sourceRef && j.sourceType !== 'manual'
            ? () =>
                navigateByRecordReference({
                  number: j.sourceRef,
                  recordId: j.sourceId || undefined,
                  recordType: j.sourceKind || j.sourceType,
                  setCurrentView,
                })
            : undefined,
      });
    }
    if (j.reverses) {
      nodes.push({
        id: `rev-of-${j.reverses.id}`,
        type: 'Reverses Journal',
        number: j.reverses.entryNumber,
        status: 'reversed',
        meta: `Original Date ${fmtDate(j.reverses.txnDate)}`,
        onClick: onOpenJournalById ? () => onOpenJournalById(j.reverses.id) : undefined,
      });
    }
    if (j.reversedBy) {
      nodes.push({
        id: `rev-by-${j.reversedBy.id}`,
        type: 'Reversed By Journal',
        number: j.reversedBy.entryNumber,
        status: 'posted',
        meta: `Reversal Date ${fmtDate(j.reversedBy.txnDate)}`,
        onClick: onOpenJournalById ? () => onOpenJournalById(j.reversedBy.id) : undefined,
      });
    }
    return nodes;
  }, [workspace, onOpenJournalById, setCurrentView]);

  if (loading && !workspace) {
    return <WorkspaceLoadingState backLabel="Journal Entries" onBack={onBack} label="Loading journal entry workspace…" />;
  }
  if (error && !workspace) {
    return <WorkspaceErrorState backLabel="Journal Entries" onBack={onBack} onRetry={onRefresh} error={error} />;
  }
  if (!workspace?.journal) return null;

  const { journal, period, lines = [], attachments = [], auditEntries = [], permissions = {} } = workspace;

  const tabs: TabOption<JeTabId>[] = [
    { id: 'lines', label: 'Debit / Credit Lines', badge: lines.length },
    { id: 'related', label: 'Source & Reversals', badge: relatedNodes.length || undefined },
    { id: 'attachments', label: 'Attachments', badge: attachments.length || undefined },
    { id: 'activity', label: 'Audit Trail', badge: auditEntries.length || undefined },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Journal Entries
        </button>
        <div className="flex flex-wrap items-center gap-1.5">
          {permissions.canReverse && onReverse && (
            <Button size="sm" variant="danger" onClick={() => onReverse(journal.id)}>
              <RotateCcw className="h-3.5 w-3.5" />
              Reverse Entry
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void printVerifiedBackendDocument('journal_entry', journal.id).catch(err =>
                void appDialog.alert({
                  title: 'Verification QR Required',
                  message: err?.message || 'Unable to prepare verified journal voucher print',
                  tone: 'amber',
                })
              )
            }
          >
            <Printer className="h-3.5 w-3.5" />
            Print Voucher
          </Button>
          <Button size="sm" variant="ghost" onClick={onRefresh} title="Refresh">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {!journal.isBalanced && (
        <InlineAlert tone="error">
          <strong>Unbalanced Entry:</strong> Total debits do not equal total credits (difference {fmtMoney(journal.difference)}).
        </InlineAlert>
      )}

      {journal.reversedBy && (
        <InlineAlert tone="warning">
          <strong>Reversed Entry:</strong> This journal entry was reversed by{' '}
          <span className="font-mono font-semibold">{journal.reversedBy.entryNumber}</span> on{' '}
          {fmtDate(journal.reversedBy.txnDate)}.
        </InlineAlert>
      )}

      <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <BookOpen className="h-3 w-3" /> General Ledger Journal Entry
              </span>
              <StatusBadge tone={docStatusTone(journal.status)}>{humanizeStatus(journal.status)}</StatusBadge>
              <StatusBadge tone={journal.isBalanced ? 'success' : 'danger'}>
                {journal.isBalanced ? 'Balanced' : 'Unbalanced'}
              </StatusBadge>
              {journal.isAdjusting && <StatusBadge tone="info">Adjusting</StatusBadge>}
              {journal.immutable && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                  <Lock className="h-3 w-3" /> Immutable Posted Entry
                </span>
              )}
            </div>
            <h1 className="font-mono text-xl font-bold text-slate-900 dark:text-white">{journal.entryNumber}</h1>
            <div className="text-xs text-slate-700 dark:text-slate-200">{journal.description || '—'}</div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
              <span>Date: {fmtDate(journal.txnDate)}</span>
              <span>Source: {humanizeStatus(journal.sourceKind || journal.sourceType)}</span>
              {journal.reference && <span>Ref: <span className="font-mono">{journal.reference}</span></span>}
              {period && (
                <span className="inline-flex items-center gap-1">
                  <Calendar className="h-3 w-3" />
                  Period: {period.name} ({humanizeStatus(period.status)})
                </span>
              )}
            </div>
          </div>
          <div className="text-right text-[11px] text-slate-500 dark:text-slate-400">
            <div>Created by {journal.createdBy || 'system'}</div>
            {journal.postedBy && <div>Posted by {journal.postedBy}</div>}
            <div>{fmtDateTime(journal.postedAt || journal.createdAt)}</div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <WorkspaceKpiTile label="Total Debits" value={fmtMoney(journal.totalDebit)} />
          <WorkspaceKpiTile label="Total Credits" value={fmtMoney(journal.totalCredit)} />
          <WorkspaceKpiTile
            label="Out-of-Balance Diff"
            value={fmtMoney(journal.difference)}
            tone={journal.isBalanced ? 'success' : 'danger'}
          />
          <WorkspaceKpiTile
            label="Fiscal Period"
            value={period ? period.name : 'Unassigned'}
            sub={period ? humanizeStatus(period.status) : undefined}
            tone={period?.status === 'closed' ? 'warning' : 'default'}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <div className="rounded-xl border border-slate-200/80 bg-white dark:border-white/[0.08] dark:bg-slate-900/60">
            <div className="border-b border-slate-200/80 px-3 pt-2 print:hidden dark:border-white/[0.08]">
              <Tabs tabs={tabs} value={activeTab} onChange={setActiveTab} />
            </div>
            <div className="p-4">
              {activeTab === 'lines' && (
                <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
                  <table className="w-full text-left text-xs">
                    <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03]">
                      <tr>
                        <th className="px-3">Account</th>
                        <th className="px-3">Line Description</th>
                        <th className="px-3 text-right">Debit</th>
                        <th className="px-3 text-right">Credit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                      {lines.map((l: any) => (
                        <tr key={l.id} className="h-9">
                          <td className="whitespace-nowrap px-3 font-medium text-slate-900 dark:text-white">
                            <span className="font-mono text-slate-500">{l.accountCode}</span> · {l.accountName}
                          </td>
                          <td className="px-3 text-slate-600 dark:text-slate-300">{l.description || '—'}</td>
                          <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums text-slate-900 dark:text-white">
                            {Number(l.debit) > 0 ? fmtMoney(l.debit) : '—'}
                          </td>
                          <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums text-slate-900 dark:text-white">
                            {Number(l.credit) > 0 ? fmtMoney(l.credit) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="h-9 border-t border-slate-200 bg-slate-50/80 font-semibold dark:border-white/[0.1] dark:bg-white/[0.04]">
                      <tr>
                        <td colSpan={2} className="px-3 text-right text-slate-600 dark:text-slate-300">
                          Double-Entry Totals
                        </td>
                        <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums">
                          {fmtMoney(journal.totalDebit)}
                        </td>
                        <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums">
                          {fmtMoney(journal.totalCredit)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}

              {activeTab === 'related' && (
                <WorkspaceRelatedTree
                  rootLabel={journal.entryNumber}
                  nodes={relatedNodes}
                  emptyMessage="Manual standalone journal entry with no linked reversals."
                />
              )}

              {activeTab === 'attachments' && <WorkspaceAttachmentsCard attachments={attachments} />}

              {activeTab === 'activity' && (
                <TransactionAuditTimeline
                  entries={auditEntries}
                  loading={false}
                  error={null}
                  notice={permissions.canReadAudit ? null : 'Audit logs require audit read permission.'}
                  emptyMessage="No audit entries recorded for this journal entry."
                />
              )}
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Posting Metadata</h2>
            <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
              <WorkspaceSpecRow label="Entry Number" value={journal.entryNumber} mono strong />
              <WorkspaceSpecRow label="Transaction Date" value={fmtDate(journal.txnDate)} />
              <WorkspaceSpecRow label="Source Module" value={humanizeStatus(journal.sourceType)} />
              {journal.sourceRef && <WorkspaceSpecRow label="Source Ref" value={journal.sourceRef} mono />}
              <WorkspaceSpecRow label="Adjusting Entry" value={journal.isAdjusting ? 'Yes' : 'No'} />
              <WorkspaceSpecRow label="Posted" value={journal.isPosted ? 'Yes (Immutable)' : 'Draft'} />
              <WorkspaceSpecRow label="Lines" value={lines.length} mono />
            </dl>
            {journal.memo && (
              <div className="mt-3 rounded-lg bg-slate-50 p-2.5 text-xs text-slate-600 dark:bg-white/[0.03] dark:text-slate-300">
                <div className="mb-0.5 text-[11px] font-semibold text-slate-500">Narration / Memo</div>
                {journal.memo}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
