import React, { useEffect, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { formatCurrency } from '../../utils/currency';
import { documentsApi } from '../../services/documentsApi';
import { mapApiPreviewToModel } from '../../types/documents';
import { Loader2, CheckCircle2, AlertCircle, FileText, Printer, Truck, ShieldCheck } from 'lucide-react';
import { ModalShell, ModalHeader, InlineAlert } from '../common/ui';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';

const STEP_LABEL: Record<string, string> = {
  production: 'Completing production…',
  qc: 'Approving quality control…',
  delivery: 'Recording physical delivery…',
  invoice: 'Posting consolidated invoice…',
  completed: 'Finalising…',
};

/**
 * One-click examination batch workflow: consolidated preview -> one final
 * (attested) confirmation -> durable server checkpoints -> completed summary
 * with independent production-job and invoice references.
 */
export const ExamGroupWorkflowModal: React.FC<{ groupId: number; onClose: () => void }> = ({
  groupId,
  onClose,
}) => {
  const { getExamGroupSummary, runExamGroupWorkflow, companyProfile, openDocumentPreview } = useAccounting();
  const currency = companyProfile.currency || 'K';
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;

  const [summary, setSummary] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recipient, setRecipient] = useState('');
  const [dispatchDate, setDispatchDate] = useState(new Date().toISOString().slice(0, 10));
  const [attested, setAttested] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setSummary(await getExamGroupSummary(groupId));
    } catch (e: any) {
      setError(e?.message || 'Failed to load the examination batch summary');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId]);

  const openInvoice = async () => {
    if (!summary?.invoiceId) return;
    try {
      const preview = await documentsApi.getDocumentPreview('invoice', Number(summary.invoiceId));
      openDocumentPreview(mapApiPreviewToModel(preview, currency));
    } catch (e: any) {
      setError(e?.message || 'Could not open the generated invoice');
    }
  };

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const s = await runExamGroupWorkflow(groupId, {
        dispatchDate,
        recipientName: recipient || null,
        onProgress: (st) => setStep(st),
      });
      setSummary(s);
    } catch (e: any) {
      setError(e?.message || 'The batch workflow failed. Completed steps are saved; retry to resume.');
    } finally {
      setBusy(false);
      setStep(null);
    }
  };

  const subtitle = `Group ${summary?.groupReference ? summary.groupReference.slice(0, 8) : groupId}${
    summary
      ? ` · ${summary.classCount} classes · ${summary.subjectCount} papers · ${summary.learnerCount} learners`
      : ' · Loading batch…'
  }`;

  return (
    <ModalShell
      open
      onClose={() => !busy && onClose()}
      size="4xl"
      titleId="exam-workflow-title"
    >
      <ModalHeader
        titleId="exam-workflow-title"
        title={summary?.assessmentName || 'Examination Batch Workflow'}
        subtitle={subtitle}
        icon={<Printer className="h-4 w-4" />}
        tone="brand"
        onClose={() => !busy && onClose()}
      />

      <div className="min-h-0 flex-1 overflow-y-auto p-4 min-[600px]:p-5">
        {error && (
          <div className="mb-4">
            <InlineAlert tone="error">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{error}</span>
                <button type="button" onClick={load} className="text-xs font-semibold underline underline-offset-2">
                  Reload summary
                </button>
              </div>
            </InlineAlert>
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-slate-200 p-12 text-body text-slate-500 dark:border-white/10 dark:text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading batch summary…
          </div>
        ) : summary ? (
          <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-[minmax(0,1fr)_272px]">
            {/* Left column: Breakdown + Attestation */}
            <div className="space-y-4">
              <div className="surface overflow-hidden">
                <div className="border-b border-slate-200 bg-slate-50/80 px-4 py-2.5 dark:border-white/10 dark:bg-white/[0.03]">
                  <span className="modal-section-title !mb-0">Batch Breakdown</span>
                </div>
                {isMobileLayout ? (
                  <div className="divide-y divide-slate-200 dark:divide-white/10">
                    {summary.classes.map((cls: any) => (
                      <div key={cls.batchId} className="space-y-2 p-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="font-semibold text-slate-800 dark:text-slate-100">{cls.className}</div>
                            <div className="text-2xs text-slate-500 dark:text-slate-400">
                              {cls.learnersCount} learners
                            </div>
                          </div>
                          <div className="font-mono text-sm font-semibold text-slate-700 dark:text-slate-200">
                            {formatCurrency(cls.learnersCount * cls.pricePerLearner, currency)}
                          </div>
                        </div>
                        <div className="space-y-1.5 border-t border-slate-100 pt-2 dark:border-white/[0.06]">
                          {cls.subjects.map((s: any) => (
                            <div
                              key={s.paperId}
                              className="flex items-center justify-between gap-2 rounded-lg bg-slate-50/70 px-2.5 py-1.5 text-2xs dark:bg-white/[0.03]"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-medium text-slate-700 dark:text-slate-200">{s.subjectName}</div>
                                <div className="text-slate-500 dark:text-slate-400">
                                  Qty {s.copies} · {s.status}
                                </div>
                              </div>
                              <div className="shrink-0 font-mono font-semibold text-slate-700 dark:text-slate-200">
                                {formatCurrency(s.materialCost, currency)}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-body">
                      <thead>
                        <tr className="border-b border-slate-100 text-2xs uppercase tracking-wider text-slate-500 dark:border-white/[0.06] dark:text-slate-400">
                          <th className="px-4 py-2.5 text-left font-semibold">Class / Subject</th>
                          <th className="px-4 py-2.5 text-right font-semibold">Qty</th>
                          <th className="px-4 py-2.5 text-right font-semibold">Cost</th>
                          <th className="px-4 py-2.5 text-left font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summary.classes.map((cls: any) => (
                          <React.Fragment key={cls.batchId}>
                            <tr className="bg-slate-50/90 dark:bg-white/[0.04]">
                              <td className="px-4 py-2 font-semibold text-slate-800 dark:text-slate-100" colSpan={2}>
                                {cls.className} · {cls.learnersCount} learners
                              </td>
                              <td className="px-4 py-2 text-right font-mono font-semibold text-slate-700 dark:text-slate-200">
                                {formatCurrency(cls.learnersCount * cls.pricePerLearner, currency)}
                              </td>
                              <td className="px-4 py-2" />
                            </tr>
                            {cls.subjects.map((s: any) => (
                              <tr key={s.paperId} className="border-t border-slate-100 dark:border-white/[0.06]">
                                <td className="px-4 py-2 text-slate-600 dark:text-slate-300">{s.subjectName}</td>
                                <td className="px-4 py-2 text-right font-mono text-slate-600 dark:text-slate-300">{s.copies}</td>
                                <td className="px-4 py-2 text-right font-mono text-slate-600 dark:text-slate-300">
                                  {formatCurrency(s.materialCost, currency)}
                                </td>
                                <td className="px-4 py-2 text-2xs text-slate-500 dark:text-slate-400">{s.status}</td>
                              </tr>
                            ))}
                          </React.Fragment>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {!summary.invoiced ? (
                <div className="surface space-y-3 p-4">
                  <div className="flex items-center gap-2 text-2xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <Truck className="h-3.5 w-3.5" /> Physical Delivery Attestation
                  </div>
                  <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
                    <div>
                      <label htmlFor="exam-recipient" className="app-label">Received by</label>
                      <input
                        id="exam-recipient"
                        value={recipient}
                        onChange={e => setRecipient(e.target.value)}
                        placeholder="Recipient name"
                        className="app-input"
                      />
                    </div>
                    <div>
                      <label htmlFor="exam-dispatch-date" className="app-label">Dispatch date</label>
                      <input
                        id="exam-dispatch-date"
                        type="date"
                        value={dispatchDate}
                        onChange={e => setDispatchDate(e.target.value)}
                        className="app-input app-input-mono"
                      />
                    </div>
                  </div>
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-caption text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={attested}
                      onChange={e => setAttested(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-brand-600"
                    />
                    <span>
                      I confirm the entire batch has been physically produced, quality-checked and delivered. This records real delivery and posts one consolidated school invoice.
                    </span>
                  </label>
                </div>
              ) : (
                <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-800 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-200">
                  <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" />
                  <div className="text-caption">
                    <div className="font-semibold">Batch completed & invoiced</div>
                    <p className="mt-0.5 opacity-90">
                      Production job <span className="font-mono font-semibold">{summary.parentJobNumber || '—'}</span> and invoice{' '}
                      <span className="font-mono font-semibold">{summary.invoiceNumber || '—'}</span> have been finalised.
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Right column: live Batch Summary Preview */}
            <aside className="modal-paper h-fit space-y-3 p-4 min-[900px]:sticky min-[900px]:top-0">
              <div className="modal-section-title">Batch Summary</div>

              <div className="space-y-2 text-caption">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Production job</span>
                  <span className="truncate font-mono text-2xs font-semibold text-slate-900 dark:text-white">
                    {summary.parentJobNumber || 'Pending'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Invoice</span>
                  <span className="truncate font-mono text-2xs font-semibold text-slate-900 dark:text-white">
                    {summary.invoiceNumber || 'Not posted'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Scope</span>
                  <span className="font-mono text-2xs text-slate-700 dark:text-slate-200">
                    {summary.classCount} cls · {summary.subjectCount} ppr
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Learners</span>
                  <span className="font-mono text-2xs font-semibold text-slate-800 dark:text-slate-100">
                    {summary.learnerCount}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5 border-t border-dashed border-slate-200 pt-3 dark:border-white/10">
                <div className="text-2xs font-semibold uppercase tracking-wider text-slate-400">Checkpoints</div>
                <div className="flex flex-wrap gap-1.5">
                  <Chip ok={summary.productionCompleted} label="Production" />
                  <Chip ok={summary.qcApproved} label="QC approved" />
                  <Chip ok={summary.delivered} label="Delivered" />
                  <Chip ok={summary.invoiced} label="Invoiced" />
                </div>
              </div>

              <div className="border-t border-slate-200 pt-3 dark:border-white/10">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Total WIP Cost
                  </span>
                  <span className="font-mono text-lg font-bold tabular-nums text-brand-700 dark:text-brand-400">
                    {formatCurrency(summary.totalCost, currency)}
                  </span>
                </div>
              </div>

              {!summary.invoiced && !attested && (
                <div className="flex items-start gap-2 rounded-lg bg-amber-50 p-2.5 text-2xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>Tick delivery attestation before posting the consolidated invoice.</span>
                </div>
              )}
            </aside>
          </div>
        ) : null}
      </div>

      <footer className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-[22px] py-3.5 dark:border-white/10">
        <span className="modal-status">
          {summary?.invoiced
            ? 'Batch completed and invoiced'
            : busy && step
            ? STEP_LABEL[step] || 'Processing…'
            : 'Delivery attestation required before invoicing'}
        </span>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => !busy && onClose()}
            disabled={busy}
            className="btn btn-secondary modal-btn-secondary"
          >
            Close
          </button>
          {summary && !summary.invoiced && (
            <button
              type="button"
              onClick={run}
              disabled={busy || !attested}
              className="btn modal-btn-primary"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              <span>{busy && step ? STEP_LABEL[step] || 'Processing…' : 'Generate Production & Invoice'}</span>
            </button>
          )}
          {summary?.invoiced && (
            <button
              type="button"
              onClick={openInvoice}
              disabled={!summary.invoiceId}
              className="btn modal-btn-primary"
            >
              <FileText className="h-3.5 w-3.5" />
              <span>Open Invoice {summary.invoiceNumber || ''}</span>
            </button>
          )}
        </div>
      </footer>
    </ModalShell>
  );
};

const Chip: React.FC<{ ok: boolean; label: string }> = ({ ok, label }) => (
  <span
    className={`rounded-md border px-2 py-0.5 text-2xs font-semibold ${
      ok
        ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
        : 'border-slate-200 bg-slate-50 text-slate-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-400'
    }`}
  >
    {label}
  </span>
);
