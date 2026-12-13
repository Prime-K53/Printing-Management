import React, { useCallback, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Banknote,
  CheckCircle2,
  FileText,
  History,
  Lock,
  Printer,
  RefreshCw,
  Send,
  ShieldAlert,
  User,
  XCircle,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { navigateByRecordReference } from '../../services/recordNavigation';
import { SendDocumentModal } from '../modals/SendDocumentModal';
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
  WorkspaceApprovalsCard,
  WorkspaceAttachmentsCard,
  WorkspaceErrorState,
  WorkspaceJournalCard,
  WorkspaceKpiTile,
  WorkspaceLoadingState,
  WorkspaceSpecRow,
  docStatusTone,
  fmtDate,
  fmtDateTime,
  humanizeStatus,
} from './DocumentWorkspaceParts';

export interface ExpenseDetailsWorkspaceProps {
  workspace: any | null;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onRefresh: () => void;
  onSubmit?: (claimId: number) => void;
  onApprove?: (claimId: number) => void;
  onReject?: (claimId: number) => void;
  onReimburse?: (claimId: number) => void;
  moreActionsNode?: React.ReactNode;
}

type ExpenseTabId = 'details' | 'ledger' | 'attachments' | 'approvals' | 'activity';

export const ExpenseDetailsWorkspace: React.FC<ExpenseDetailsWorkspaceProps> = ({
  workspace,
  loading,
  error,
  onBack,
  onRefresh,
  onSubmit,
  onApprove,
  onReject,
  onReimburse,
  moreActionsNode,
}) => {
  const { companyProfile, setCurrentView } = useAccounting();
  const [activeTab, setActiveTab] = useState<ExpenseTabId>('details');
  const [sendOpen, setSendOpen] = useState(false);

  const expense = workspace?.expense ?? null;
  const claimant = workspace?.claimant ?? null;
  const totals = workspace?.totals ?? null;
  const journal = workspace?.journal ?? null;
  const attachments: any[] = workspace?.attachments ?? [];
  const approvals: any[] = workspace?.approvals ?? [];
  const auditEntries: any[] = workspace?.auditEntries ?? [];
  const controls = workspace?.controls ?? { makerCheckerBlocked: false, isCapitalAccount: false };
  const permissions = workspace?.permissions ?? {};

  const currencyCode = expense?.currencyCode || companyProfile.currency || 'MWK';
  const fmtMoney = useCallback(
    (v: string | number | null | undefined) => {
      if (v === null || v === undefined || v === '') return '—';
      const n = Number(v);
      return Number.isFinite(n) ? formatCurrency(n, currencyCode) : String(v);
    },
    [currencyCode]
  );

  const inlineApprovalEvents = useMemo(() => {
    if (!expense) return [];
    const events: Array<{
      label: string;
      actor?: string | null;
      at?: string | null;
      note?: string | null;
      tone: 'success' | 'danger' | 'info' | 'warning' | 'neutral';
    }> = [];
    if (expense.submittedAt) {
      events.push({
        label: 'Submitted for Approval',
        actor: claimant?.name || expense.createdBy,
        at: expense.submittedAt,
        tone: 'info',
      });
    }
    if (expense.approvedAt) {
      events.push({
        label: 'Approved',
        actor: expense.approvedBy,
        at: expense.approvedAt,
        tone: 'success',
      });
    }
    if (expense.rejectedAt) {
      events.push({
        label: 'Rejected',
        actor: expense.rejectedBy,
        at: expense.rejectedAt,
        note: expense.rejectionReason,
        tone: 'danger',
      });
    }
    if (expense.reimbursedAt) {
      events.push({
        label: 'Reimbursed',
        actor: null,
        at: expense.reimbursedAt,
        note: [
          expense.reimbursementMethod ? humanizeStatus(expense.reimbursementMethod) : null,
          expense.reimbursementRef ? `Ref: ${expense.reimbursementRef}` : null,
        ]
          .filter(Boolean)
          .join(' · '),
        tone: 'success',
      });
    }
    return events;
  }, [expense, claimant]);

  const tabs = useMemo<TabOption<ExpenseTabId>[]>(
    () => [
      { id: 'details', label: 'Details & Notes' },
      { id: 'ledger', label: 'Accounting Ledger', badge: journal ? journal.lines?.length ?? 1 : 0 },
      { id: 'attachments', label: 'Supporting Documents', badge: attachments.length },
      {
        id: 'approvals',
        label: 'Approvals',
        badge: approvals.length + inlineApprovalEvents.length,
      },
      { id: 'activity', label: 'Activity', badge: auditEntries.length },
    ],
    [journal, attachments.length, approvals.length, inlineApprovalEvents.length, auditEntries.length]
  );

  if (loading && !workspace) {
    return (
      <WorkspaceLoadingState
        backLabel="Expense Claims"
        onBack={onBack}
        label="Loading expense claim details…"
      />
    );
  }

  if (error || !expense) {
    return (
      <WorkspaceErrorState
        backLabel="Expense Claims"
        onBack={onBack}
        onRetry={onRefresh}
        error={error || 'Expense claim could not be found.'}
      />
    );
  }

  const outstandingNum = Number(totals?.outstandingAmount ?? 0);

  return (
    <div className="space-y-4">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Expense Claims
        </button>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onRefresh} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          {permissions.canSubmit && onSubmit && (
            <Button size="sm" variant="primary" onClick={() => onSubmit(expense.id)}>
              <Send className="h-3.5 w-3.5" />
              Submit for Approval
            </Button>
          )}
          {permissions.canApprove && onApprove && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => onApprove(expense.id)}
              disabled={controls.makerCheckerBlocked}
              title={
                controls.makerCheckerBlocked
                  ? 'Maker-checker control: a different reviewer must approve this claim.'
                  : undefined
              }
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Approve
            </Button>
          )}
          {permissions.canReject && onReject && (
            <Button size="sm" variant="secondary" onClick={() => onReject(expense.id)}>
              <XCircle className="h-3.5 w-3.5 text-rose-600" />
              Reject
            </Button>
          )}
          {permissions.canReimburse && onReimburse && (
            <Button size="sm" variant="primary" onClick={() => onReimburse(expense.id)}>
              <Banknote className="h-3.5 w-3.5" />
              Record Reimbursement
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => setSendOpen(true)}>
            <Send className="h-3.5 w-3.5" />
            Share
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void printVerifiedBackendDocument('expense_claim', expense.id).catch(err =>
                void appDialog.alert({
                  title: 'Verification QR Required',
                  message: err?.message || 'Unable to prepare verified expense voucher print',
                  tone: 'amber',
                })
              )
            }
          >
            <Printer className="h-3.5 w-3.5" />
            Print
          </Button>
          {moreActionsNode}
        </div>
      </div>

      {/* Header Card */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-sm dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Internal Expense Claim
              </span>
              <StatusBadge tone={docStatusTone(expense.approvalStatus)}>
                Approval: {humanizeStatus(expense.approvalStatus)}
              </StatusBadge>
              <StatusBadge tone={docStatusTone(expense.paymentStatus)}>
                Payment: {humanizeStatus(expense.paymentStatus)}
              </StatusBadge>
              {expense.immutable && (
                <StatusBadge tone="neutral">
                  <span className="inline-flex items-center gap-1">
                    <Lock className="h-3 w-3" />
                    Immutable
                  </span>
                </StatusBadge>
              )}
            </div>
            <h1 className="font-mono text-xl font-bold tracking-tight text-slate-900 dark:text-white">
              {expense.claimNumber}
            </h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              <span>
                Claimant:{' '}
                <span className="font-semibold text-slate-900 dark:text-white">
                  {claimant?.name || 'Employee'}
                </span>
              </span>
              <span>· Claim date: {fmtDate(expense.claimDate)}</span>
              <span>· Category: {humanizeStatus(expense.category)}</span>
            </div>
          </div>
          <div className="text-right text-[11px] text-slate-500 dark:text-slate-400">
            <div>Created by {expense.createdBy || 'System'}</div>
            <div>{fmtDateTime(expense.createdAt)}</div>
            {expense.updatedAt && <div>Updated {fmtDateTime(expense.updatedAt)}</div>}
          </div>
        </div>

        {/* KPI Strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <WorkspaceKpiTile
            label="Total Claim Amount"
            value={fmtMoney(totals?.totalAmount)}
            sub={`Currency: ${currencyCode}`}
          />
          <WorkspaceKpiTile
            label="Category"
            value={humanizeStatus(expense.category)}
            sub={expense.expenseAccount || 'Account pending'}
          />
          <WorkspaceKpiTile
            label="Approval Status"
            value={humanizeStatus(expense.approvalStatus)}
            sub={
              expense.approvedBy
                ? `Approved by ${expense.approvedBy}`
                : expense.rejectedBy
                  ? `Rejected by ${expense.rejectedBy}`
                  : 'Independent of payment'
            }
            tone={
              expense.approvalStatus === 'approved'
                ? 'success'
                : expense.approvalStatus === 'rejected'
                  ? 'danger'
                  : 'warning'
            }
          />
          <WorkspaceKpiTile
            label="Outstanding"
            value={fmtMoney(totals?.outstandingAmount)}
            sub={`Paid: ${fmtMoney(totals?.amountPaid)}`}
            tone={
              expense.paymentStatus === 'paid'
                ? 'success'
                : outstandingNum > 0
                  ? 'warning'
                  : 'default'
            }
          />
        </div>
      </div>

      {/* Control Warnings */}
      {controls.makerCheckerBlocked && expense.status === 'submitted' && (
        <InlineAlert tone="warning">
          <span className="inline-flex items-center gap-1.5">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              <strong>Maker-checker control:</strong> You created or submitted this expense claim.
              A different authorised reviewer must approve it to maintain segregation of duties.
            </span>
          </span>
        </InlineAlert>
      )}

      {controls.isCapitalAccount && (
        <InlineAlert tone="warning">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              <strong>Capital expenditure check:</strong>{' '}
              {expense.classificationWarning ||
                'This claim posts to a fixed-asset account. Review whether it should be capitalised under Fixed Assets.'}
            </span>
          </span>
        </InlineAlert>
      )}

      {expense.status === 'rejected' && expense.rejectionReason && (
        <InlineAlert tone="error">
          <strong>Claim rejected:</strong> {expense.rejectionReason}
        </InlineAlert>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <User className="h-3.5 w-3.5" />
            Claimant & Employee
          </div>
          <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
            <WorkspaceSpecRow label="Name" value={claimant?.name || 'Employee'} strong />
            {claimant?.username && (
              <WorkspaceSpecRow label="Username" value={claimant.username} mono />
            )}
            {claimant?.email && <WorkspaceSpecRow label="Email" value={claimant.email} />}
            <WorkspaceSpecRow label="Claim Date" value={fmtDate(expense.claimDate)} />
            <WorkspaceSpecRow label="Submitted" value={fmtDateTime(expense.submittedAt)} />
          </dl>
        </div>

        <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <FileText className="h-3.5 w-3.5" />
            Classification & Accounts
          </div>
          <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
            <WorkspaceSpecRow label="Category" value={humanizeStatus(expense.category)} />
            <WorkspaceSpecRow
              label="Expense Account"
              value={expense.expenseAccount || 'Not assigned'}
            />
            {expense.expenseAccountType && (
              <WorkspaceSpecRow
                label="Account Type"
                value={humanizeStatus(expense.expenseAccountType)}
              />
            )}
            <WorkspaceSpecRow
              label="Disbursement Account"
              value={expense.bankAccount || 'Pending reimbursement'}
            />
            {expense.reimbursementMethod && (
              <WorkspaceSpecRow
                label="Payment Method"
                value={humanizeStatus(expense.reimbursementMethod)}
              />
            )}
            {expense.reimbursementRef && (
              <WorkspaceSpecRow
                label="Payment Reference"
                value={expense.reimbursementRef}
                mono
              />
            )}
          </dl>
        </div>

        <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/[0.08] dark:bg-slate-900/60">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <Banknote className="h-3.5 w-3.5" />
            Financial Summary
          </div>
          <dl className="divide-y divide-slate-100 dark:divide-white/[0.06]">
            <WorkspaceSpecRow label="Base Amount" value={fmtMoney(totals?.baseAmount)} mono />
            <WorkspaceSpecRow label="Tax" value={fmtMoney(totals?.taxAmount)} mono />
            <WorkspaceSpecRow
              label="Total Claim"
              value={fmtMoney(totals?.totalAmount)}
              mono
              strong
            />
            <WorkspaceSpecRow
              label="Amount Reimbursed"
              value={fmtMoney(totals?.amountPaid)}
              mono
            />
            <WorkspaceSpecRow
              label="Outstanding"
              value={fmtMoney(totals?.outstandingAmount)}
              mono
              strong
            />
          </dl>
        </div>
      </div>

      {/* Tabs */}
      <div className="rounded-xl border border-slate-200/80 bg-white dark:border-white/[0.08] dark:bg-slate-900/60">
        <div className="border-b border-slate-200/80 px-4 pt-2 dark:border-white/[0.08]">
          <Tabs<ExpenseTabId> tabs={tabs} value={activeTab} onChange={setActiveTab} />
        </div>

        <div className="p-4">
          {activeTab === 'details' && (
            <div className="space-y-4">
              <div className="rounded-lg border border-slate-200/80 bg-slate-50/60 p-3.5 dark:border-white/[0.08] dark:bg-white/[0.02]">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Description / Business Purpose
                </div>
                <p className="mt-1 whitespace-pre-wrap text-sm text-slate-900 dark:text-white">
                  {expense.description || 'No description provided.'}
                </p>
              </div>

              {expense.notes && (
                <div className="rounded-lg border border-slate-200/80 bg-white p-3.5 dark:border-white/[0.08] dark:bg-slate-900/40">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Internal Notes
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-xs text-slate-700 dark:text-slate-300">
                    {expense.notes}
                  </p>
                </div>
              )}

              {expense.immutable && (
                <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-600 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-300">
                  This expense claim is posted and locked to preserve general ledger integrity.
                  Adjustments require a reversing journal entry.
                </div>
              )}
            </div>
          )}

          {activeTab === 'ledger' && (
            <WorkspaceJournalCard
              journal={journal}
              fmtMoney={fmtMoney}
              onOpenJournal={(entryNumber) =>
                navigateByRecordReference({
                  number: entryNumber,
                  recordType: 'journal',
                  setCurrentView,
                })
              }
            />
          )}

          {activeTab === 'attachments' && (
            <WorkspaceAttachmentsCard
              attachments={attachments}
              emptyMessage="No receipts, till slips, or supporting vouchers attached to this claim."
            />
          )}

          {activeTab === 'approvals' && (
            <WorkspaceApprovalsCard
              approvals={approvals}
              fmtMoney={fmtMoney}
              inlineEvents={inlineApprovalEvents}
            />
          )}

          {activeTab === 'activity' && (
            <div>
              <div className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
                <History className="h-3.5 w-3.5" />
                Expense Claim Activity Timeline
              </div>
              <TransactionAuditTimeline
                entries={auditEntries}
                loading={false}
                error={null}
                notice={
                  permissions.canReadAudit
                    ? null
                    : 'Viewing the activity timeline requires audit log read permission.'
                }
                emptyMessage="No audit events recorded for this expense claim yet."
              />
            </div>
          )}
        </div>
      </div>

      <SendDocumentModal
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        document={{
          documentType: 'Expense Claim',
          documentNumber: expense.claimNumber,
          title: `Internal Expense Claim ${expense.claimNumber}`,
          recipientName: claimant?.name || undefined,
          recipientEmail: claimant?.email || undefined,
          amountLabel: fmtMoney(totals?.totalAmount),
          dateLabel: fmtDate(expense.claimDate),
          statusLabel: humanizeStatus(expense.status),
          summaryText: [
            `Internal Expense Claim: ${expense.claimNumber}`,
            `Claimant: ${claimant?.name || 'Employee'}`,
            `Category: ${humanizeStatus(expense.category)} · Date: ${fmtDate(expense.claimDate)}`,
            `Amount: ${fmtMoney(totals?.totalAmount)}`,
            `Approval: ${humanizeStatus(expense.approvalStatus)} · Payment: ${humanizeStatus(expense.paymentStatus)}`,
          ].join('\n'),
        }}
      />
    </div>
  );
};
