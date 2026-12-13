import React from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  GitBranch,
  Loader2,
  Paperclip,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { Button, EmptyState, InlineAlert, StatusBadge, type Tone } from '../common/ui';

export function fmtQty(value: string | number | null | undefined, maxDecimals = 2): string {
  if (value === null || value === undefined || value === '') return '—';
  const num = Number(value);
  if (!Number.isFinite(num)) return String(value);
  return num.toLocaleString(undefined, {
    minimumFractionDigits: num % 1 === 0 ? 0 : 2,
    maximumFractionDigits: maxDecimals,
  });
}

export function fmtDate(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function fmtDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function docStatusTone(status: string | null | undefined): Tone {
  const s = String(status || '').toLowerCase();
  if (
    [
      'posted',
      'paid',
      'approved',
      'reimbursed',
      'confirmed',
      'fulfilled',
      'fully_received',
      'fully_billed',
      'invoiced',
      'received',
      'delivered',
      'completed',
      'matched',
      'closed',
    ].includes(s)
  ) {
    return 'success';
  }
  if (
    [
      'open',
      'partial',
      'partially_fulfilled',
      'partially_received',
      'partially_billed',
      'partially_invoiced',
      'in_progress',
      'in_production',
      'reserved',
      'ready',
      'submitted',
      'pending_approval',
      'sent',
      'in_transit',
    ].includes(s)
  ) {
    return 'info';
  }
  if (['draft', 'pending', 'pending_receipt', 'pending_bill', 'overdue', 'on_hold', 'unreceived', 'unbilled', 'uninvoiced', 'unpaid', 'unfulfilled'].includes(s)) {
    return 'warning';
  }
  if (['voided', 'reversed', 'cancelled', 'rejected', 'discrepancy'].includes(s)) {
    return 'danger';
  }
  return 'neutral';
}

export function humanizeStatus(status: string | null | undefined): string {
  const s = String(status || '').trim();
  if (!s) return 'Unknown';
  return s
    .replace(/_/g, ' ')
    .replace(/\b\w/g, ch => ch.toUpperCase());
}

export const WorkspaceLoadingState: React.FC<{
  backLabel: string;
  onBack: () => void;
  label?: string;
}> = ({ backLabel, onBack, label = 'Loading document workspace…' }) => (
  <div className="space-y-4">
    <button
      type="button"
      onClick={onBack}
      className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
    >
      <ArrowLeft className="h-3.5 w-3.5" />
      Back to {backLabel}
    </button>
    <div className="flex min-h-[320px] flex-col items-center justify-center rounded-xl border border-slate-200/80 bg-white p-10 text-center dark:border-white/[0.08] dark:bg-slate-900/60">
      <Loader2 className="h-6 w-6 animate-spin text-blue-600 dark:text-blue-400" />
      <p className="mt-3 text-sm font-medium text-slate-700 dark:text-slate-200">{label}</p>
    </div>
  </div>
);

export const WorkspaceErrorState: React.FC<{
  backLabel: string;
  onBack: () => void;
  onRetry: () => void;
  error: string;
}> = ({ backLabel, onBack, onRetry, error }) => (
  <div className="space-y-4">
    <button
      type="button"
      onClick={onBack}
      className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
    >
      <ArrowLeft className="h-3.5 w-3.5" />
      Back to {backLabel}
    </button>
    <InlineAlert tone="error">
      <strong>Unable to load document:</strong> {error}
    </InlineAlert>
    <div className="flex gap-2">
      <Button size="sm" variant="secondary" onClick={onRetry}>
        <RefreshCw className="h-3.5 w-3.5" />
        Retry
      </Button>
      <Button size="sm" variant="ghost" onClick={onBack}>
        Return to {backLabel}
      </Button>
    </div>
  </div>
);

/**
 * Workspace KPI tile in the PrimeERPsystem Rounding Analytics card design:
 * horizontal card, 4px tone left bar, 10px uppercase label, 18px/600 value,
 * 10px sub-text. Icon tile renders only when `icon` is provided.
 */
export const WorkspaceKpiTile: React.FC<{
  label: string;
  value: string;
  sub?: string;
  tone?: 'default' | 'success' | 'warning' | 'danger';
  icon?: React.ReactNode;
}> = ({ label, value, sub, tone = 'default', icon }) => {
  const toneStyle =
    tone === 'danger'
      ? { borderColor: 'var(--color-danger)', iconBg: 'color-mix(in srgb, var(--color-danger) 8%, transparent)', iconColor: 'var(--color-danger)' }
      : tone === 'warning'
        ? { borderColor: 'var(--color-gold-500)', iconBg: 'var(--color-gold-100)', iconColor: 'var(--color-gold-500)' }
        : tone === 'success'
          ? {
              borderColor: 'var(--color-success)',
              iconBg: 'color-mix(in srgb, var(--color-success) 10%, transparent)',
              iconColor: 'var(--color-success)',
            }
          : {
              borderColor: 'var(--color-line-strong)',
              iconBg: 'var(--color-surface-inset)',
              iconColor: 'var(--color-fg-subtle)',
            };
  return (
    <div
      style={{
        background: 'var(--color-surface)',
        padding: '12px 16px',
        borderRadius: 12,
        boxShadow: '0 1px 3px rgb(0 0 0 / 0.04)',
        border: '1.4px solid var(--color-line)',
        borderLeft: `4px solid ${toneStyle.borderColor}`,
        display: 'flex',
        alignItems: 'center',
        gap: 16,
      }}
    >
      {icon && (
        <div
          className="[&>svg]:h-5 [&>svg]:w-5"
          style={{ padding: 10, borderRadius: 9, background: toneStyle.iconBg, color: toneStyle.iconColor, flexShrink: 0 }}
          aria-hidden="true"
        >
          {icon}
        </div>
      )}
      <div style={{ minWidth: 0, flex: 1 }}>
        <p style={{ fontSize: 10, fontWeight: 700, color: 'var(--color-fg-subtle)', textTransform: 'uppercase', letterSpacing: -0.01, margin: '0 0 4px' }}>
          {label}
        </p>
        <p style={{ fontSize: 18, fontWeight: 600, color: 'var(--color-fg)', margin: 0 }}>{value}</p>
        {sub && <p style={{ fontSize: 10, color: 'var(--color-fg-subtle)', margin: '2px 0 0' }}>{sub}</p>}
      </div>
    </div>
  );
};

export const WorkspaceSpecRow: React.FC<{
  label: string;
  value: React.ReactNode;
  mono?: boolean;
  strong?: boolean;
}> = ({ label, value, mono, strong }) => (
  <div className="flex items-start justify-between gap-3 py-1.5 text-xs">
    <dt className="shrink-0 text-slate-500 dark:text-slate-400">{label}</dt>
    <dd
      className={`text-right ${mono ? 'font-mono tabular-nums' : ''} ${
        strong
          ? 'font-bold text-slate-900 dark:text-white'
          : 'font-medium text-slate-800 dark:text-slate-200'
      }`}
    >
      {value ?? '—'}
    </dd>
  </div>
);

export interface RelatedDocNode {
  id: string;
  type: string;
  number: string;
  meta?: string;
  status?: string;
  amount?: string;
  onClick?: () => void;
  children?: RelatedDocNode[];
}

export const WorkspaceRelatedTree: React.FC<{
  rootLabel: string;
  nodes: RelatedDocNode[];
  emptyMessage?: string;
}> = ({ rootLabel, nodes, emptyMessage = 'No linked documents yet.' }) => {
  if (nodes.length === 0) {
    return (
      <EmptyState
        icon={<GitBranch className="h-6 w-6" />}
        title="No related documents"
        description={emptyMessage}
      />
    );
  }

  const renderNode = (node: RelatedDocNode, depth = 0) => (
    <div key={node.id} className={depth > 0 ? 'ml-5 border-l border-slate-200 pl-3 dark:border-white/[0.1]' : ''}>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/70 bg-slate-50/60 px-3 py-2 text-xs dark:border-white/[0.06] dark:bg-white/[0.02]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{node.type}</span>
            {node.onClick ? (
              <button
                type="button"
                onClick={node.onClick}
                className="inline-flex items-center gap-0.5 font-mono font-bold text-blue-700 hover:underline dark:text-blue-400"
              >
                {node.number}
                <ArrowUpRight className="h-3 w-3" />
              </button>
            ) : (
              <span className="font-mono font-bold text-slate-900 dark:text-white">{node.number}</span>
            )}
            {node.status && (
              <StatusBadge tone={docStatusTone(node.status)}>{humanizeStatus(node.status)}</StatusBadge>
            )}
          </div>
          {node.meta && <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">{node.meta}</div>}
        </div>
        {node.amount && (
          <div className="shrink-0 font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-white">
            {node.amount}
          </div>
        )}
      </div>
      {node.children && node.children.length > 0 && (
        <div className="mt-1.5 space-y-1.5">
          {node.children.map(ch => renderNode(ch, depth + 1))}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
        <GitBranch className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
        <span className="font-mono">{rootLabel}</span>
      </div>
      <div className="ml-2 space-y-2 border-l border-slate-200 pl-3 dark:border-white/[0.1]">
        {nodes.map(n => renderNode(n, 0))}
      </div>
    </div>
  );
};

export const WorkspaceJournalCard: React.FC<{
  journal: any | null;
  fmtMoney: (v: string | number | null | undefined) => string;
  onOpenJournal?: (entryNumber: string) => void;
}> = ({ journal, fmtMoney, onOpenJournal }) => {
  if (!journal) {
    return (
      <EmptyState
        icon={<BookOpen className="h-6 w-6" />}
        title="No posted journal entry"
        description="This document has not posted an accounting entry to the general ledger yet."
      />
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-xs dark:border-white/[0.08] dark:bg-white/[0.03]">
        <div>
          <span className="text-slate-500">Journal Entry: </span>
          {onOpenJournal ? (
            <button
              type="button"
              onClick={() => onOpenJournal(journal.entryNumber)}
              className="inline-flex items-center gap-0.5 font-mono font-bold text-blue-700 hover:underline dark:text-blue-400"
            >
              {journal.entryNumber}
              <ArrowUpRight className="h-3 w-3" />
            </button>
          ) : (
            <span className="font-mono font-bold text-slate-900 dark:text-white">{journal.entryNumber}</span>
          )}
          <span className="ml-2 text-slate-500">· {fmtDate(journal.txnDate)}</span>
        </div>
        <StatusBadge tone={journal.isBalanced ? 'success' : 'danger'}>
          {journal.isBalanced ? 'Balanced' : 'Unbalanced'}
        </StatusBadge>
      </div>
      <div className="overflow-x-auto rounded-lg border border-slate-200/80 dark:border-white/[0.08]">
        <table className="w-full text-left text-xs">
          <thead className="h-8 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-white/[0.03] dark:text-slate-400">
            <tr>
              <th className="px-3">Account</th>
              <th className="px-3">Description</th>
              <th className="px-3 text-right">Debit</th>
              <th className="px-3 text-right">Credit</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
            {(journal.lines || []).map((l: any) => (
              <tr key={l.id} className="h-9">
                <td className="whitespace-nowrap px-3 font-medium text-slate-800 dark:text-slate-100">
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
                Totals
              </td>
              <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums text-slate-900 dark:text-white">
                {fmtMoney(journal.totalDebit)}
              </td>
              <td className="whitespace-nowrap px-3 text-right font-mono tabular-nums text-slate-900 dark:text-white">
                {fmtMoney(journal.totalCredit)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
};

export const WorkspaceAttachmentsCard: React.FC<{
  attachments: any[];
  emptyMessage?: string;
}> = ({ attachments, emptyMessage = 'No supporting files attached.' }) => {
  if (!attachments || attachments.length === 0) {
    return (
      <EmptyState
        icon={<Paperclip className="h-6 w-6" />}
        title="No attachments"
        description={emptyMessage}
      />
    );
  }
  return (
    <div className="divide-y divide-slate-100 rounded-lg border border-slate-200/80 dark:divide-white/[0.06] dark:border-white/[0.08]">
      {attachments.map((att: any) => (
        <div key={att.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
          <div className="min-w-0">
            <div className="truncate font-semibold text-slate-800 dark:text-slate-100">{att.name}</div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {att.contentType || 'file'} · {fmtBytes(Number(att.sizeBytes || 0))}
              {att.uploadedBy ? ` · Uploaded by ${att.uploadedBy}` : ''}
              {att.createdAt ? ` · ${fmtDate(att.createdAt)}` : ''}
            </div>
          </div>
          <a
            href={`/api/uploads/files/${att.fileId}`}
            target="_blank"
            rel="noreferrer"
            className="shrink-0 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-white/[0.1] dark:bg-slate-800 dark:text-slate-200"
          >
            Download
          </a>
        </div>
      ))}
    </div>
  );
};

export const WorkspaceApprovalsCard: React.FC<{
  approvals: any[];
  fmtMoney: (v: string | number | null | undefined) => string;
  inlineEvents?: Array<{ label: string; actor?: string | null; at?: string | null; note?: string | null; tone: Tone }>;
}> = ({ approvals, fmtMoney, inlineEvents = [] }) => {
  if (approvals.length === 0 && inlineEvents.length === 0) {
    return (
      <EmptyState
        icon={<ShieldCheck className="h-6 w-6" />}
        title="No approval records"
        description="Approval requests and authorization decisions will appear here."
      />
    );
  }
  return (
    <div className="space-y-2.5">
      {inlineEvents.map((ev, i) => (
        <div
          key={`ev-${i}`}
          className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/60 px-3.5 py-2.5 text-xs dark:border-white/[0.08] dark:bg-white/[0.02]"
        >
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-100">
              <CheckCircle2 className="h-3.5 w-3.5 text-slate-400" />
              <span>{ev.label}</span>
              <StatusBadge tone={ev.tone}>{ev.label}</StatusBadge>
            </div>
            <div className="text-[11px] text-slate-500">
              {ev.actor ? `By ${ev.actor}` : 'System'}
              {ev.at ? ` · ${fmtDateTime(ev.at)}` : ''}
            </div>
            {ev.note && <div className="text-[11px] text-slate-600 dark:text-slate-300">{ev.note}</div>}
          </div>
        </div>
      ))}
      {approvals.map((a: any) => (
        <div
          key={a.id}
          className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-slate-200/80 bg-white px-3.5 py-2.5 text-xs dark:border-white/[0.08] dark:bg-slate-900/50"
        >
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-slate-900 dark:text-white">
                {humanizeStatus(a.actionType)}
              </span>
              <StatusBadge tone={docStatusTone(a.status)}>{humanizeStatus(a.status)}</StatusBadge>
            </div>
            <div className="text-[11px] text-slate-500">
              Requested by {a.requestedBy || '—'} · {fmtDateTime(a.requestedAt)}
              {a.decidedBy ? ` · Decided by ${a.decidedBy} (${fmtDateTime(a.decidedAt)})` : ''}
            </div>
            {a.note && <div className="text-[11px] text-slate-600 dark:text-slate-300">{a.note}</div>}
          </div>
          <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
            {fmtMoney(a.amount)}
          </div>
        </div>
      ))}
    </div>
  );
};
