import React, { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, Loader2 } from 'lucide-react';
import { commercialApi } from '../../services/commercialApi';
import { useAccounting } from '../../context/AccountingContext';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { InlineAlert, MobileRecordCard, ModalHeader, ModalShell, StatusBadge } from '../common/ui';

interface Props {
  bill: any;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export const ThreeWayMatchInspectionModal: React.FC<Props> = ({ bill, isOpen, onClose, onSuccess }) => {
  const { triggerShortcutNotice } = useAccounting();
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;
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
    <ModalShell open={isOpen} onClose={onClose} size="3xl" titleId="three-way-title">
      <ModalHeader
        titleId="three-way-title"
        title="Three-Way Match"
        subtitle={`Bill ${bill.billNumber} · Purchase order, receipt and bill alignment`}
        icon={
          matchStatus === 'matched' ? (
            <CheckCircle2 className="h-5 w-5" strokeWidth={1.8} />
          ) : (
            <AlertTriangle className="h-5 w-5" strokeWidth={1.8} />
          )
        }
        onClose={onClose}
      />

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 min-[600px]:p-5 text-body">
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-slate-600 dark:text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> Evaluating the match…
          </div>
        ) : (
          <>
            <div className="surface overflow-hidden">
              {isMobileLayout ? (
                discrepancies.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs font-medium text-emerald-600 dark:text-emerald-400">
                    No variances detected. Purchase order, receipt and bill are aligned.
                  </div>
                ) : (
                  <div className="record-card-list p-3">
                    {discrepancies.map((d: any, i: number) => (
                      <MobileRecordCard
                        key={i}
                        title={d.varianceType || d.variance_type || 'Variance'}
                        subtitle={`Line ${d.lineIndex || d.line_index || '—'}`}
                        amount={d.deltaAmount ?? d.delta_amount ?? '—'}
                        amountLabel="Delta"
                        fields={[
                          { label: 'Expected', value: d.expectedValue ?? d.expected_value ?? '—', mono: true },
                          { label: 'Actual', value: d.actualValue ?? d.actual_value ?? '—', mono: true },
                          ...(d.note ? [{ label: 'Note', value: d.note, fullWidth: true }] : []),
                        ]}
                      />
                    ))}
                  </div>
                )
              ) : (
                <div className="overflow-x-auto">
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
              )}
            </div>

            {Array.isArray(result?.matrix) && result.matrix.length > 0 && (
              <div className="surface overflow-hidden">
                <div className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-2xs font-semibold text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-500">
                  Line match matrix
                  {result?.tolerances ? ` · price tolerance ${result.tolerances.price} · quantity tolerance ${result.tolerances.quantity}` : ''}
                </div>
                {isMobileLayout ? (
                  <div className="record-card-list p-3">
                    {result.matrix.map((m: any) => (
                      <MobileRecordCard
                        key={m.lineIndex}
                        title={m.description || `Line ${m.lineIndex}`}
                        subtitle={`Line ${m.lineIndex}`}
                        badge={
                          <StatusBadge tone={m.hasVariance ? 'warning' : 'success'}>
                            {m.hasVariance ? 'Variance' : 'Aligned'}
                          </StatusBadge>
                        }
                        fields={[
                          { label: 'Bill qty', value: m.billQty, mono: true },
                          { label: 'PO qty', value: m.poQty ?? '—', mono: true },
                          { label: 'Receipt qty', value: m.grnQty ?? '—', mono: true },
                          { label: 'Bill / PO unit', value: `${m.billUnitCost} / ${m.poUnitCost ?? '—'}`, mono: true },
                        ]}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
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
                    className="btn modal-btn-primary w-full min-[600px]:w-auto"
                  >
                    {evaluating ? 'Approving…' : 'Approve Variance'}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 min-[600px]:px-[22px] py-3.5 dark:border-white/10">
        <span className="modal-status">Status: {matchStatus}</span>
        <button type="button" onClick={onClose} className="btn btn-secondary modal-btn-secondary w-full min-[600px]:w-auto">
          Close
        </button>
      </div>
    </ModalShell>
  );
};