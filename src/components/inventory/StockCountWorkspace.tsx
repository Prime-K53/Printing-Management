import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardList,
  EyeOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { commercialApi } from '../../services/commercialApi';
import { financeControlsApi } from '../../services/financeControlsApi';
import { useAuth } from '../../context/AuthContext';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import {
  Button,
  EmptyState,
  InlineAlert,
  LoadingState,
  StatusBadge,
} from '../common/ui';
import { StockCountModal } from './StockCountModal';

function statusTone(status: string): 'warning' | 'info' | 'success' | 'danger' | 'neutral' {
  switch (status) {
    case 'draft':
      return 'warning';
    case 'submitted':
      return 'info';
    case 'posted':
      return 'success';
    case 'voided':
      return 'danger';
    default:
      return 'neutral';
  }
}

function fmtDateTime(val?: string | null): string {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const StockCountWorkspace: React.FC = () => {
  const { hasPermission, user } = useAuth();
  const { companyProfile, triggerShortcutNotice } = useAccounting();
  const currency = companyProfile.currency || 'K';

  const canCount = hasPermission('inventory:count');
  const canReview =
    hasPermission('approvals:decide') || hasPermission('inventory:approve_valuation');
  const canDecideApproval = hasPermission('approvals:decide');
  const currentUserId = user?.id != null ? Number(user.id) : null;

  const [locations, setLocations] = useState<string[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [locationFilter, setLocationFilter] = useState<string>('');
  const [counts, setCounts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<any | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Editable draft lines
  const [draftNotes, setDraftNotes] = useState('');
  const [draftQtys, setDraftQtys] = useState<Record<number, string>>({});

  // Workflow inputs
  const [recountReason, setRecountReason] = useState('');
  const [showRecountForm, setShowRecountForm] = useState(false);
  const [reviewNote, setReviewNote] = useState('');
  const [approvalDecisionNote, setApprovalDecisionNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const [newModalOpen, setNewModalOpen] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [locs, rows] = await Promise.all([
        commercialApi.listStockCountLocations().catch(() => []),
        commercialApi.listStockCounts({
          status: statusFilter,
          location: locationFilter || undefined,
        }),
      ]);
      setLocations(locs);
      setCounts(rows);
      if (selectedId == null && rows.length > 0) {
        setSelectedId(rows[0].countId);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load stock counts.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, locationFilter, selectedId]);

  const loadDetail = useCallback(async (id: number) => {
    setDetailLoading(true);
    setActionError(null);
    try {
      const d = await commercialApi.getStockCount(id);
      setDetail(d);
      setDraftNotes(d.notes || '');
      const qtys: Record<number, string> = {};
      for (const line of d.lines || []) {
        qtys[line.itemId] = String(Number(line.countedQty ?? 0));
      }
      setDraftQtys(qtys);
      setReviewNote(d.reviewNote || '');
      setShowRecountForm(false);
      setRecountReason('');
    } catch (err: any) {
      setActionError(err?.message || 'Failed to load stock count detail.');
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (selectedId != null) {
      void loadDetail(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId, loadDetail]);

  const isSelfApprover = useMemo(() => {
    if (!detail || currentUserId == null) return false;
    const req = detail.approvalRequest;
    if (req && Number(req.requestedBy) === currentUserId) return true;
    if (detail.createdBy != null && Number(detail.createdBy) === currentUserId) return true;
    if (detail.submittedBy != null && Number(detail.submittedBy) === currentUserId) return true;
    return false;
  }, [detail, currentUserId]);

  const runAction = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setActionMessage(null);
    try {
      await fn();
    } catch (err: any) {
      setActionError(err?.message || 'Operation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDraft = () =>
    runAction(async () => {
      if (!detail) return;
      const lines = (detail.lines || []).map((l: any) => ({
        itemId: l.itemId,
        variantId: l.variantId ?? null,
        countedQty: draftQtys[l.itemId] ?? l.countedQty,
      }));
      const updated = await commercialApi.updateStockCount(detail.countId, {
        notes: draftNotes.trim() || null,
        lines,
      });
      setDetail(updated);
      setActionMessage(`Draft ${updated.countNumber} saved.`);
      await loadList();
    });

  const handleSubmit = () =>
    runAction(async () => {
      if (!detail) return;
      // Save any pending qty edits before submitting
      if (detail.status === 'draft' && canCount) {
        await commercialApi.updateStockCount(detail.countId, {
          notes: draftNotes.trim() || null,
          lines: (detail.lines || []).map((l: any) => ({
            itemId: l.itemId,
            variantId: l.variantId ?? null,
            countedQty: draftQtys[l.itemId] ?? l.countedQty,
          })),
        });
      }
      const submitted = await commercialApi.submitStockCount(detail.countId, draftNotes.trim() || null);
      setDetail(submitted);
      triggerShortcutNotice(`Stock count ${submitted.countNumber} submitted for review.`);
      setActionMessage(`Stock count ${submitted.countNumber} submitted for independent review.`);
      await loadList();
    });

  const handleReview = () =>
    runAction(async () => {
      if (!detail) return;
      const reviewed = await commercialApi.reviewStockCount(detail.countId, reviewNote.trim() || null);
      setDetail(reviewed);
      triggerShortcutNotice(`Review recorded on ${reviewed.countNumber}.`);
      setActionMessage(`Variance review recorded on ${reviewed.countNumber}.`);
      await loadList();
    });

  const handleRecount = () =>
    runAction(async () => {
      if (!detail) return;
      if (!recountReason.trim()) {
        setActionError('Provide a reason explaining why a recount is required.');
        return;
      }
      await commercialApi.recountStockCount(detail.countId, recountReason.trim());
      triggerShortcutNotice(`Recount requested for ${detail.countNumber}.`);
      setActionMessage(`Count ${detail.countNumber} returned to draft for physical recount.`);
      setShowRecountForm(false);
      setRecountReason('');
      await loadDetail(detail.countId);
      await loadList();
    });

  const handlePost = () =>
    runAction(async () => {
      if (!detail) return;
      const res = await commercialApi.postStockCount(detail.countId, {
        notes: draftNotes.trim() || null,
        approvalRequestId: detail.approvalRequest?.id ?? null,
      });
      if (res.approvalRequired) {
        triggerShortcutNotice('Write-off approval required before posting.');
        setActionMessage(
          res.message ||
            'An independent authorised approver must approve this material write-off before it can be posted.'
        );
      } else if (res.stockCount) {
        triggerShortcutNotice(
          `Stock count ${res.stockCount.countNumber} posted${res.stockCount.entryNumber ? ` · ${res.stockCount.entryNumber}` : ''}.`
        );
        setActionMessage(
          `Stock count ${res.stockCount.countNumber} posted to inventory and the general ledger.`
        );
      }
      await loadDetail(detail.countId);
      await loadList();
    });

  const handleApproveRequest = () =>
    runAction(async () => {
      if (!detail?.approvalRequest?.id) return;
      await financeControlsApi.approve(detail.approvalRequest.id, approvalDecisionNote.trim() || undefined);
      setApprovalDecisionNote('');
      triggerShortcutNotice('Write-off approval granted.');
      setActionMessage('Write-off approval granted. An authorised counter can now post the adjustment.');
      await loadDetail(detail.countId);
      await loadList();
    });

  const handleRejectRequest = () =>
    runAction(async () => {
      if (!detail?.approvalRequest?.id) return;
      if (!approvalDecisionNote.trim()) {
        setActionError('A decision note is required when rejecting a write-off approval.');
        return;
      }
      await financeControlsApi.reject(detail.approvalRequest.id, approvalDecisionNote.trim());
      setApprovalDecisionNote('');
      triggerShortcutNotice('Write-off approval rejected.');
      setActionMessage('Write-off approval rejected. Request a recount or adjust the count.');
      await loadDetail(detail.countId);
      await loadList();
    });

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
            aria-label="Filter stock counts by status"
          >
            <option value="all">All statuses</option>
            <option value="draft">Draft / Recount</option>
            <option value="submitted">Submitted for review</option>
            <option value="posted">Posted</option>
          </select>
          <select
            value={locationFilter}
            onChange={e => setLocationFilter(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
            aria-label="Filter stock counts by location"
          >
            <option value="">All locations</option>
            {locations.map(loc => (
              <option key={loc} value={loc}>
                {loc}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => void loadList()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          {canCount && (
            <Button size="sm" variant="primary" onClick={() => setNewModalOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              New Stock Count
            </Button>
          )}
        </div>
      </div>

      {error && <InlineAlert tone="error">{error}</InlineAlert>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left list */}
        <div className="lg:col-span-5 surface overflow-hidden">
          {loading && counts.length === 0 ? (
            <LoadingState label="Loading stock counts…" />
          ) : counts.length === 0 ? (
            <EmptyState
              icon={<ClipboardList className="h-6 w-6" />}
              title="No stock counts yet"
              description="Start a location-scoped blind count to record physical quantities without exposing system balances."
            />
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[600px] overflow-y-auto">
              {counts.map(c => {
                const isActive = c.countId === selectedId;
                return (
                  <li key={c.countId}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(c.countId)}
                      className={`w-full text-left px-4 py-3 transition-colors ${
                        isActive
                          ? 'bg-blue-50/70 dark:bg-blue-950/30 border-l-2 border-blue-600'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/50 border-l-2 border-transparent'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                          {c.countNumber}
                        </span>
                        <StatusBadge tone={statusTone(c.status)}>
                          {c.status}
                        </StatusBadge>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-600 dark:text-slate-400">
                        <span>{c.countDate}</span>
                        <span>· {c.location || 'All locations'}</span>
                        <span>· {c.lineCount} item{c.lineCount === 1 ? '' : 's'}</span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {c.blindCount && (
                          <span className="inline-flex items-center gap-1 rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                            <EyeOff className="h-2.5 w-2.5" />
                            Blind
                          </span>
                        )}
                        {c.recountRequested && (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                            <RotateCcw className="h-2.5 w-2.5" />
                            Recount
                          </span>
                        )}
                        {c.approvalRequest && (
                          <span className="inline-flex items-center gap-1 rounded bg-indigo-100 dark:bg-indigo-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-800 dark:text-indigo-300">
                            Approval: {c.approvalRequest.status}
                          </span>
                        )}
                        <span className="ml-auto font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                          {c.blindRedacted || c.netVariance === null
                            ? 'Redacted'
                            : formatCurrency(Number(c.netVariance), currency)}
                        </span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Right detail workspace */}
        <div className="lg:col-span-7 surface p-4 space-y-4">
          {!selectedId ? (
            <EmptyState
              icon={<ClipboardList className="h-6 w-6" />}
              title="Select a stock count"
              description="Choose a count from the list to enter physical quantities, submit for review, inspect variances, or approve/post adjustments."
            />
          ) : detailLoading && !detail ? (
            <LoadingState label="Loading stock count…" />
          ) : !detail ? (
            <InlineAlert tone="error">{actionError || 'Stock count unavailable.'}</InlineAlert>
          ) : (
            <>
              {/* Header */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-mono text-base font-bold text-slate-900 dark:text-white">
                      {detail.countNumber}
                    </h3>
                    <StatusBadge tone={statusTone(detail.status)} showIcon>
                      {detail.status.charAt(0).toUpperCase() + detail.status.slice(1)}
                    </StatusBadge>
                    {detail.blindCount && (
                      <span className="inline-flex items-center gap-1 rounded bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                        <EyeOff className="h-3 w-3" />
                        Blind Count
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    Date: <span className="font-mono">{detail.countDate}</span> · Location:{' '}
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {detail.location || 'Company-wide'}
                    </span>
                    {detail.entryNumber && (
                      <>
                        {' '}
                        · Journal: <span className="font-mono font-semibold">{detail.entryNumber}</span>
                      </>
                    )}
                  </div>
                </div>
                <Button size="sm" variant="secondary" onClick={() => void loadDetail(detail.countId)} disabled={busy}>
                  <RefreshCw className={`h-3.5 w-3.5 ${detailLoading ? 'animate-spin' : ''}`} />
                </Button>
              </div>

              {detail.blindRedacted && (
                <InlineAlert tone="warning">
                  <strong>Blind Count Active — Hidden Values Redacted.</strong> System quantities, unit costs,
                  and variance values are withheld by the server and will only be revealed to authorised
                  reviewers after submission (or once posted).
                </InlineAlert>
              )}

              {detail.recountRequested && (
                <InlineAlert tone="warning">
                  <strong>Recount Requested</strong>
                  {detail.recountRequestedByName ? ` by ${detail.recountRequestedByName}` : ''}
                  {detail.recountReason ? ` — ${detail.recountReason}` : ''}
                </InlineAlert>
              )}

              {actionError && <InlineAlert tone="error">{actionError}</InlineAlert>}
              {actionMessage && <InlineAlert tone="success">{actionMessage}</InlineAlert>}

              {/* Attribution / Segregation-of-duties trail */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-[11px] bg-slate-50 dark:bg-slate-800/40 rounded-lg p-3">
                <div>
                  <div className="text-slate-500">Counted By</div>
                  <div className="font-semibold text-slate-800 dark:text-slate-200">
                    {detail.createdByName || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Submitted By</div>
                  <div className="font-semibold text-slate-800 dark:text-slate-200">
                    {detail.submittedByName || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Reviewed / Approved</div>
                  <div className="font-semibold text-slate-800 dark:text-slate-200">
                    {detail.approvedByName || detail.reviewedByName || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Posted By</div>
                  <div className="font-semibold text-slate-800 dark:text-slate-200">
                    {detail.postedByName || '—'}
                  </div>
                  {detail.postedAt && (
                    <div className="text-[10px] text-slate-500">{fmtDateTime(detail.postedAt)}</div>
                  )}
                </div>
              </div>

              {/* Approval Policy & Linked Request */}
              {!detail.blindRedacted && detail.approvalPolicy && detail.status !== 'posted' && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
                      <ShieldCheck className="h-4 w-4 text-blue-600" />
                      Write-off Approval Policy
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {detail.approvalPolicy.isEnabled
                        ? `Enabled · Threshold ${formatCurrency(Number(detail.approvalPolicy.thresholdAmount), currency)}`
                        : 'Disabled (small-business direct posting with attribution)'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-[11px]">
                    <span>
                      Net Variance:{' '}
                      <strong className="font-mono">
                        {formatCurrency(Number(detail.netVariance ?? 0), currency)}
                      </strong>
                    </span>
                    <span>
                      Negative Write-off:{' '}
                      <strong className="font-mono text-rose-600 dark:text-rose-400">
                        {formatCurrency(Number(detail.negativeVarianceValue ?? 0), currency)}
                      </strong>
                    </span>
                    {detail.approvalPolicy.requiresApproval && (
                      <span className="font-semibold text-amber-700 dark:text-amber-300">
                        Independent approval required before posting
                      </span>
                    )}
                  </div>
                </div>
              )}

              {detail.approvalRequest && (
                <div className="rounded-lg border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/50 dark:bg-indigo-950/20 p-3 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-900 dark:text-indigo-200">
                      <ShieldAlert className="h-4 w-4" />
                      Write-off Approval Request #{detail.approvalRequest.id}
                    </span>
                    <StatusBadge
                      tone={
                        detail.approvalRequest.status === 'approved'
                          ? 'success'
                          : detail.approvalRequest.status === 'rejected'
                          ? 'danger'
                          : 'warning'
                      }
                    >
                      {detail.approvalRequest.status}
                    </StatusBadge>
                  </div>
                  <div className="text-[11px] text-slate-700 dark:text-slate-300 space-y-0.5">
                    <div>
                      Requested by: <strong>{detail.approvalRequest.requestedByName || `User #${detail.approvalRequest.requestedBy}`}</strong>
                      {detail.approvalRequest.amount !== null && (
                        <>
                          {' '}
                          · Amount: <strong className="font-mono">{formatCurrency(Number(detail.approvalRequest.amount), currency)}</strong>
                        </>
                      )}
                    </div>
                    {detail.approvalRequest.decidedByName && (
                      <div>
                        Decided by: <strong>{detail.approvalRequest.decidedByName}</strong>
                        {detail.approvalRequest.decidedAt ? ` (${fmtDateTime(detail.approvalRequest.decidedAt)})` : ''}
                        {detail.approvalRequest.decisionNote ? ` — ${detail.approvalRequest.decisionNote}` : ''}
                      </div>
                    )}
                  </div>
                  {detail.approvalRequest.status === 'pending' && canDecideApproval && (
                    isSelfApprover ? (
                      <div className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                        Segregation of duties: you cannot approve a write-off for a count you created, submitted, or requested. An independent authorised approver must decide.
                      </div>
                    ) : (
                      <div className="space-y-2 pt-1">
                        <input
                          type="text"
                          value={approvalDecisionNote}
                          onChange={e => setApprovalDecisionNote(e.target.value)}
                          placeholder="Approval / rejection note (required for reject)"
                          className="app-input text-xs w-full"
                        />
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" variant="primary" disabled={busy} onClick={handleApproveRequest}>
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Approve Write-off
                          </Button>
                          <Button size="sm" variant="danger" disabled={busy} onClick={handleRejectRequest}>
                            Reject Write-off
                          </Button>
                        </div>
                      </div>
                    )
                  )}
                </div>
              )}

              {/* Notes */}
              {detail.status === 'draft' && canCount ? (
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Count Notes
                  </label>
                  <textarea
                    rows={2}
                    value={draftNotes}
                    onChange={e => setDraftNotes(e.target.value)}
                    className="app-input w-full text-xs"
                  />
                </div>
              ) : detail.notes ? (
                <div className="text-xs text-slate-600 dark:text-slate-400">
                  <span className="font-semibold text-slate-800 dark:text-slate-200">Notes: </span>
                  {detail.notes}
                </div>
              ) : null}

              {/* Lines Table */}
              <div className="overflow-x-auto border border-slate-200/80 dark:border-slate-800 rounded-lg">
                <table className="data-table data-table-compact">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th className="text-right">Counted Qty</th>
                      {!detail.blindRedacted && <th className="text-right">System Qty</th>}
                      {!detail.blindRedacted && <th className="text-right">Variance Qty</th>}
                      {!detail.blindRedacted && <th className="text-right">Unit Cost</th>}
                      {!detail.blindRedacted && <th className="text-right">Variance Value</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {(detail.lines || []).map((l: any) => {
                      const varQty = l.varianceQty !== null ? Number(l.varianceQty) : null;
                      const varVal = l.varianceValue !== null ? Number(l.varianceValue) : null;
                      return (
                        <tr key={l.lineId}>
                          <td>
                            <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                              {l.sku}
                            </div>
                            <div className="text-[11px] text-slate-500">{l.name}</div>
                          </td>
                          <td className="text-right font-mono">
                            {detail.status === 'draft' && canCount ? (
                              <input
                                type="number"
                                min="0"
                                step="0.0001"
                                value={draftQtys[l.itemId] ?? ''}
                                onChange={e =>
                                  setDraftQtys(prev => ({ ...prev, [l.itemId]: e.target.value }))
                                }
                                className="w-24 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-right font-mono text-xs"
                              />
                            ) : (
                              <>
                                {Number(l.countedQty).toLocaleString()}{' '}
                                <span className="text-[10px] text-slate-400">{l.usageUnit}</span>
                              </>
                            )}
                          </td>
                          {!detail.blindRedacted && (
                            <td className="text-right font-mono text-xs text-slate-600 dark:text-slate-300">
                              {l.systemQty !== null ? Number(l.systemQty).toLocaleString() : '—'}
                            </td>
                          )}
                          {!detail.blindRedacted && (
                            <td
                              className={`text-right font-mono text-xs font-semibold ${
                                varQty === 0
                                  ? 'text-slate-400'
                                  : varQty && varQty > 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {varQty !== null ? `${varQty > 0 ? '+' : ''}${varQty.toLocaleString()}` : '—'}
                            </td>
                          )}
                          {!detail.blindRedacted && (
                            <td className="text-right font-mono text-xs">
                              {l.unitCost !== null ? formatCurrency(Number(l.unitCost), currency) : '—'}
                            </td>
                          )}
                          {!detail.blindRedacted && (
                            <td
                              className={`text-right font-mono text-xs font-semibold ${
                                varVal === 0
                                  ? 'text-slate-400'
                                  : varVal && varVal > 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {varVal !== null ? formatCurrency(varVal, currency) : '—'}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Review note input (submitted + reviewer) */}
              {detail.status === 'submitted' && canReview && (
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Reviewer Verification Note
                  </label>
                  <input
                    type="text"
                    value={reviewNote}
                    onChange={e => setReviewNote(e.target.value)}
                    placeholder="Variance explanation, spot-check confirmation…"
                    className="app-input w-full text-xs"
                  />
                </div>
              )}

              {/* Recount form */}
              {showRecountForm && (detail.status === 'draft' || detail.status === 'submitted') && (
                <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 p-3 space-y-2">
                  <label className="block text-xs font-semibold text-amber-900 dark:text-amber-200">
                    Reason for Recount
                  </label>
                  <input
                    type="text"
                    value={recountReason}
                    onChange={e => setRecountReason(e.target.value)}
                    placeholder="e.g. Large unexplained shortage in ream aisle…"
                    className="app-input w-full text-xs"
                  />
                  <div className="flex gap-2">
                    <Button size="sm" variant="primary" disabled={busy} onClick={handleRecount}>
                      Confirm Recount
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => setShowRecountForm(false)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              )}

              {/* Action bar */}
              {detail.status !== 'posted' && (
                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 dark:border-slate-800 pt-3">
                  {detail.status === 'draft' && canCount && (
                    <>
                      <Button size="sm" variant="secondary" disabled={busy} onClick={handleSaveDraft}>
                        <Save className="h-3.5 w-3.5" />
                        Save Draft
                      </Button>
                      <Button size="sm" variant="primary" disabled={busy} onClick={handleSubmit}>
                        <Send className="h-3.5 w-3.5" />
                        Submit for Review
                      </Button>
                    </>
                  )}

                  {(detail.status === 'draft' || detail.status === 'submitted') &&
                    (canCount || canReview) &&
                    !showRecountForm && (
                      <Button size="sm" variant="secondary" disabled={busy} onClick={() => setShowRecountForm(true)}>
                        <RotateCcw className="h-3.5 w-3.5" />
                        Request Recount
                      </Button>
                    )}

                  {detail.status === 'submitted' && canReview && (
                    <Button size="sm" variant="secondary" disabled={busy} onClick={handleReview}>
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Mark Reviewed
                    </Button>
                  )}

                  {(detail.status === 'submitted' || (detail.status === 'draft' && !detail.blindCount)) &&
                    canCount && (
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={busy || detail.approvalRequest?.status === 'pending'}
                        onClick={handlePost}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {detail.approvalRequest?.status === 'approved'
                          ? 'Post Approved Adjustment'
                          : 'Post Count Adjustment'}
                      </Button>
                    )}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <StockCountModal
        open={newModalOpen}
        initialLocation={locationFilter || null}
        onClose={() => setNewModalOpen(false)}
        onCreated={id => {
          setSelectedId(id);
          void loadList();
          void loadDetail(id);
        }}
        onSuccess={msg => triggerShortcutNotice(msg)}
      />
    </div>
  );
};

export default StockCountWorkspace;
