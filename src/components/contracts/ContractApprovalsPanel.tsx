import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Loader2, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import {
  customerAgreementsApi,
  type RecoveryApprovalItem,
} from '../../services/customerAgreementsApi';

interface ContractApprovalsPanelProps {
  onFeedback: (fb: { kind: 'ok' | 'err'; msg: string }) => void;
  onRefreshAll?: () => void;
}

const ACTION_LABELS: Record<string, string> = {
  sig_receipt_date_correction: 'SIG Receipt-Date Correction',
  contract_interest_posting: 'Post Simple Interest Journal',
  contract_interest_waiver: 'Interest Waiver',
  contract_demand_dispatch: 'Formal Demand Dispatch',
  contract_credit_suspension: 'Credit Suspension',
  contract_payment_extension: 'Payment Deadline Extension',
  credit_hold_release: 'Credit Reinstatement',
};

export const ContractApprovalsPanel: React.FC<ContractApprovalsPanelProps> = ({
  onFeedback,
  onRefreshAll,
}) => {
  const [approvals, setApprovals] = useState<RecoveryApprovalItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [decidingId, setDecidingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await customerAgreementsApi.listRecoveryApprovals();
      setApprovals(res.approvals || []);
    } catch (err: any) {
      onFeedback({ kind: 'err', msg: err?.message || 'Failed to load approval requests.' });
    } finally {
      setLoading(false);
    }
  }, [onFeedback]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleDecide = async (id: number, decision: 'approve' | 'reject') => {
    setDecidingId(id);
    try {
      await customerAgreementsApi.decideRecoveryApproval(id, decision, notes[id] || undefined);
      onFeedback({
        kind: 'ok',
        msg:
          decision === 'approve'
            ? `Approval request #${id} approved.`
            : `Approval request #${id} rejected.`,
      });
      await load();
      onRefreshAll?.();
    } catch (err: any) {
      onFeedback({
        kind: 'err',
        msg: err?.message || `Could not ${decision} request #${id}.`,
      });
    } finally {
      setDecidingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-slate-500">
          Maker-checker control: financial postings, waivers, demand dispatch, receipt-date
          corrections, extensions, and credit suspension require approval by a{' '}
          <strong>different</strong> authorized user.
        </div>
        <button type="button" onClick={load} className="btn btn-secondary text-xs">
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-8 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading approval queue...
        </div>
      ) : approvals.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 dark:border-white/10 dark:bg-slate-900">
          <ShieldCheck className="mx-auto mb-1 h-5 w-5 text-emerald-500" />
          No contract recovery approval requests found.
        </div>
      ) : (
        <div className="space-y-2.5">
          {approvals.map(req => (
            <div
              key={req.id}
              className="rounded-xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-slate-900"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-slate-500">#{req.id}</span>
                    <span className="text-xs font-bold text-slate-900 dark:text-white">
                      {ACTION_LABELS[req.action_type] || req.action_type}
                    </span>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                        req.status === 'pending'
                          ? 'border-amber-200 bg-amber-50 text-amber-800'
                          : req.status === 'approved'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : 'border-rose-200 bg-rose-50 text-rose-800'
                      }`}
                    >
                      {req.status}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-700 dark:text-slate-300">
                    {req.reason || 'Approval requested'}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Requested by{' '}
                    <strong>{req.requested_by_username || `User #${req.requested_by}`}</strong> on{' '}
                    {new Date(req.created_at).toLocaleString()}
                    {req.decided_by_username
                      ? ` • Decided by ${req.decided_by_username} (${new Date(
                          req.decided_at || ''
                        ).toLocaleString()})`
                      : ''}
                  </p>
                </div>

                {req.status === 'pending' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={notes[req.id] || ''}
                      onChange={e => setNotes(prev => ({ ...prev, [req.id]: e.target.value }))}
                      placeholder="Decision note..."
                      className="app-input w-44 py-1 text-xs"
                    />
                    <button
                      type="button"
                      disabled={decidingId === req.id}
                      onClick={() => handleDecide(req.id, 'approve')}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={decidingId === req.id}
                      onClick={() => handleDecide(req.id, 'reject')}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Reject
                    </button>
                  </div>
                )}
              </div>
              {req.decision_note && (
                <div className="mt-2 rounded bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600 dark:bg-slate-800/40 dark:text-slate-300">
                  Decision note: {req.decision_note}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
