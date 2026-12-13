import React, { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, X, Loader2 } from 'lucide-react';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import { InlineAlert } from '../common/ui';

interface Props {
  bill: any;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export const ThreeWayMatchInspectionModal: React.FC<Props> = ({ bill, isOpen, onClose, onSuccess }) => {
  const { triggerShortcutNotice } = useAccounting();
  const [loading, setLoading] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<any>(null);
  const [overrideReason, setOverrideReason] = useState('');

  useEffect(() => {
    if (!isOpen || !bill?.id) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setResult(null);
    commercialApi.evaluateBillThreeWayMatch(bill.id)
      .then((res) => { if (!cancelled) setResult(res); })
      .catch((err: any) => { if (!cancelled) setError(err?.message || 'Failed to evaluate match'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [isOpen, bill?.id]);

  if (!isOpen) return null;

  const discrepancies = Array.isArray(result?.discrepancies) ? result.discrepancies : [];
  const matchStatus = result?.matchStatus || bill?.matchStatus || 'unmatched';

  const handleOverride = async () => {
    const reason = overrideReason.trim();
    if (!reason) { setError('Override reason is required'); return; }
    setEvaluating(true);
    setError(null);
    try {
      await commercialApi.approveBillMatchOverride(bill.id, reason);
      triggerShortcutNotice(`Match override approved for ${bill.billNumber}`);
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to approve override');
    } finally {
      setEvaluating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="three-way-title"
        className="modal-themed flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-[18px] border border-slate-200 bg-white shadow-[0_30px_80px_rgba(8,40,38,0.28)] dark:border-white/10 dark:bg-slate-900"
      >
        <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-[22px] py-4 dark:border-white/10">
          <div className="flex min-w-0 items-start gap-3">
            <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
              {matchStatus === 'matched' ? <CheckCircle2 className="h-5 w-5" strokeWidth={1.8} /> : <AlertTriangle className="h-5 w-5" strokeWidth={1.8} />}
            </span>
            <div className="min-w-0">
              <h2 id="three-way-title" className="text-[22px] leading-tight tracking-[0.2px]">
                Three-Way Match
              </h2>
              <p className="mt-0.5 text-caption leading-relaxed opacity-80">
                Bill {bill.billNumber} · Purchase order, receipt and bill alignment
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] text-white transition-colors"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-body">
          {error && <InlineAlert tone="error">{error}</InlineAlert>}
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-slate-600 dark:text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" /> Evaluating the match…
            </div>
          ) : (
            <>
              <div className="surface overflow-hidden">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Line</th>
                      <th>Variance type</th>
                      <th className="text-right">Expected</th>
                      <th className="text-right">Actual</th>
                      <th className="text-right">Delta</th>
                      <th>Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {discrepancies.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center font-medium text-emerald-600 dark:text-emerald-400">
                          No variances detected. Purchase order, receipt and bill are aligned.
                        </td>
                      </tr>
                    ) : discrepancies.map((d: any, i: number) => (
                      <tr key={i}>
                        <td className="font-mono text-caption">{d.lineIndex || d.line_index || '—'}</td>
                        <td className="font-medium text-amber-700 dark:text-amber-400">{d.varianceType || d.variance_type}</td>
                        <td className="text-right font-mono tabular-nums">{d.expectedValue ?? d.expected_value ?? '—'}</td>
                        <td className="text-right font-mono tabular-nums">{d.actualValue ?? d.actual_value ?? '—'}</td>
                        <td className="text-right font-mono tabular-nums">{d.deltaAmount ?? d.delta_amount ?? '—'}</td>
                        <td className="text-slate-600 dark:text-slate-500">{d.note || ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {Array.isArray(result?.matrix) && result.matrix.length > 0 && (
                <div className="surface overflow-hidden">
                  <div className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-2xs font-semibold text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-500">
                    Line match matrix
                    {result?.tolerances ? ` · price tolerance ${result.tolerances.price} · quantity tolerance ${result.tolerances.quantity}` : ''}
                  </div>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Line</th>
                        <th>Description</th>
                        <th className="text-right">Bill qty</th>
                        <th className="text-right">PO qty</th>
                        <th className="text-right">Receipt qty</th>
                        <th className="text-right">Bill unit</th>
                        <th className="text-right">PO unit</th>
                        <th className="text-center">Variance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.matrix.map((m: any) => (
                        <tr key={m.lineIndex}>
                          <td className="font-mono text-caption">{m.lineIndex}</td>
                          <td>{m.description || '—'}</td>
                          <td className="text-right font-mono tabular-nums">{m.billQty}</td>
                          <td className="text-right font-mono tabular-nums">{m.poQty ?? '—'}</td>
                          <td className="text-right font-mono tabular-nums">{m.grnQty ?? '—'}</td>
                          <td className="text-right font-mono tabular-nums">{m.billUnitCost}</td>
                          <td className="text-right font-mono tabular-nums">{m.poUnitCost ?? '—'}</td>
                          <td className={`text-center font-semibold ${m.hasVariance ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                            {m.hasVariance ? 'Yes' : 'No'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {discrepancies.length > 0 && matchStatus !== 'approved_override' && (
                <div className="space-y-2 border-t border-dashed border-slate-200 pt-3 dark:border-white/10">
                  <label htmlFor="match-override" className="app-label">Manager override reason</label>
                  <textarea
                    id="match-override"
                    value={overrideReason}
                    onChange={e => setOverrideReason(e.target.value)}
                    rows={2}
                    className="app-input"
                    placeholder="Explain why the variance is acceptable…"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleOverride}
                      disabled={evaluating}
                      className="btn modal-btn-primary"
                    >
                      {evaluating ? 'Approving…' : 'Approve Variance'}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
          <span className="modal-status">Status: {matchStatus}</span>
          <button type="button" onClick={onClose} className="btn btn-secondary modal-btn-secondary">
            Close
          </button>
        </div>
      </div>
    </div>
  );
};