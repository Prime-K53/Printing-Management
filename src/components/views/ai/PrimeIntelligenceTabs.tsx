import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Bot,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  TrendingUp,
  Workflow,
  XCircle,
  AlertTriangle,
} from 'lucide-react';
import { aiApi } from '../../../services/v2Api';
import { Button, InlineAlert, Panel, StatCard, StatusBadge } from '../../common/ui';

type NoticeFn = (msg: string, tone?: 'info' | 'success' | 'error' | 'warning') => void;

const statusTone = (status: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' => {
  if (status === 'completed' || status === 'approved') return 'success';
  if (status === 'awaiting_approval' || status === 'prepared' || status === 'pending' || status === 'partially_completed') return 'warning';
  if (status === 'failed' || status === 'cancelled' || status === 'rejected') return 'danger';
  if (status === 'executing' || status === 'running') return 'info';
  return 'neutral';
};

// ─── Analyse: Cross-Module Investigation & 9 Specialist Agents ──────────────

export const AnalyseTab: React.FC<{
  onNotice: NoticeFn;
  onNavigate?: (viewId: string) => void;
  onLaunchWorkflow: (workflowType: string) => void;
}> = ({ onNotice, onNavigate, onLaunchWorkflow }) => {
  const [specialists, setSpecialists] = useState<any[]>([]);
  const [selectedSpecialist, setSelectedSpecialist] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<any | null>(null);
  const [streamLog, setStreamLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    aiApi
      .specialists()
      .then((res) => setSpecialists(res.specialists || []))
      .catch(() => setSpecialists([]));
  }, []);

  const run = async (q: string, toolIds?: string[]) => {
    const clean = q.trim();
    if (!clean || loading) return;
    setLoading(true);
    setError(null);
    setQuestion(clean);
    setStreamLog([]);
    try {
      let receivedComplete = false;
      try {
        await aiApi.investigateStream({ question: clean, toolIds }, (ev) => {
          if (ev.type === 'plan') {
            setStreamLog((prev) => [...prev, `Plan: ${(ev.specialists || []).length} specialist(s) · ${ev.modelTier} depth`]);
          } else if (ev.type === 'step_start') {
            setStreamLog((prev) => [...prev, `Running ${ev.toolName}${ev.specialistName ? ` (${ev.specialistName})` : ''}…`]);
          } else if (ev.type === 'step_done') {
            setStreamLog((prev) => [...prev, `${ev.status === 'cached' ? 'Cached' : 'Finished'} ${ev.toolId} (${ev.durationMs}ms)`]);
          } else if (ev.type === 'conflict') {
            setStreamLog((prev) => [...prev, `Conflict flagged: ${ev.conflict?.topic}`]);
          } else if (ev.type === 'complete' && ev.result) {
            receivedComplete = true;
            setResult(ev.result);
          } else if (ev.type === 'error') {
            setError(ev.message || 'Investigation failed');
          }
        });
      } catch {
        // Graceful fallback to non-streaming endpoint
      }
      if (!receivedComplete) {
        const res = await aiApi.investigate({ question: clean, toolIds });
        setResult(res);
      }
    } catch (err: any) {
      setError(err?.message || 'Investigation failed');
      onNotice(err?.message || 'Investigation failed', 'error');
    } finally {
      setLoading(false);
    }
  };

  const quickQueries = [
    "Compare this month's performance against last month.",
    'Which customers have overdue balances?',
    'Will our current inventory support all confirmed production jobs over the next 30 days?',
    'Which printing jobs are currently unprofitable?',
    'Why does the cashbook differ from the general ledger?',
    'Which suppliers have overdue purchase orders or rising bill prices?',
  ];

  const activeSpec = specialists.find((s) => s.id === selectedSpecialist);

  return (
    <div className="space-y-4">
      <Panel
        title="Cross-module investigation"
        description="Queries real, RBAC-gated ERP services directly across finance, printing, inventory, procurement, and commercial records — works even without an external LLM key."
        icon={<Search className="h-4 w-4 text-brand-600" />}
      >
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') run(question, activeSpec?.authorizedToolIds);
              }}
              placeholder="Ask a cross-module business question (e.g. Which jobs are unprofitable and what materials are short?)"
              className="h-9 min-w-[260px] flex-1 rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
            <Button
              variant="primary"
              size="sm"
              disabled={loading || !question.trim()}
              onClick={() => run(question, activeSpec?.authorizedToolIds)}
              icon={loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            >
              {loading ? 'Analysing…' : 'Investigate'}
            </Button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {quickQueries.map((q) => (
              <button
                key={q}
                type="button"
                disabled={loading}
                onClick={() => run(q)}
                className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-left text-2xs font-medium text-slate-700 hover:border-brand-300 hover:bg-brand-50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
              >
                {q}
              </button>
            ))}
          </div>

          {loading && streamLog.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-2xs text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-300">
              {streamLog.slice(-4).map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
          )}

          {error && <InlineAlert tone="error">{error}</InlineAlert>}
        </div>
      </Panel>

      {result && (
        <div className="space-y-4">
          {result.kpis?.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {result.kpis.map((k: any, idx: number) => (
                <StatCard
                  key={`${k.label}-${idx}`}
                  label={k.label}
                  value={k.value}
                  hint={k.detail}
                  tone={
                    k.tone === 'success'
                      ? 'emerald'
                      : k.tone === 'danger'
                      ? 'rose'
                      : k.tone === 'warning'
                      ? 'amber'
                      : 'blue'
                  }
                />
              ))}
            </div>
          )}

          <Panel
            title={`Investigation summary (as of ${result.asOf})`}
            description={`Specialists coordinated: ${(result.specialistIds || []).join(', ') || 'none'}${result.evidenceHash ? ` · Evidence digest: ${result.evidenceHash}` : ''}`}
            icon={<BarChart3 className="h-4 w-4 text-brand-600" />}
            actions={
              <div className="flex items-center gap-1.5">
                {result.modelTier && (
                  <StatusBadge tone="info">{result.modelTier}</StatusBadge>
                )}
                {result.completeness && (
                  <StatusBadge
                    tone={
                      result.completeness === 'complete'
                        ? 'success'
                        : result.completeness === 'partial'
                        ? 'warning'
                        : 'danger'
                    }
                  >
                    {result.completeness.replace('_', ' ')}
                  </StatusBadge>
                )}
              </div>
            }
          >
            <div className="space-y-3">
              <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-slate-700 dark:text-slate-200">
                {result.summary}
              </pre>

              {result.conflicts?.length > 0 && (
                <div className="space-y-1.5 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-700/60 dark:bg-amber-950/30">
                  <div className="text-2xs font-semibold text-amber-800 dark:text-amber-200">
                    Cross-specialist tensions &amp; resolution
                  </div>
                  {result.conflicts.map((c: any) => (
                    <div key={c.id} className="text-2xs text-amber-900 dark:text-amber-100">
                      <span className="font-semibold">{c.topic}:</span> {c.tension}{' '}
                      <span className="italic">Resolution: {c.resolution}</span>
                    </div>
                  ))}
                </div>
              )}

              {(result.verifiedFacts?.length > 0 || result.hypotheses?.length > 0 || result.recommendations?.length > 0) && (
                <div className="grid gap-3 md:grid-cols-2">
                  {result.verifiedFacts?.length > 0 && (
                    <div className="rounded-lg border border-slate-200 p-2.5 dark:border-white/10">
                      <div className="mb-1 text-2xs font-semibold text-slate-800 dark:text-slate-200">Verified Facts</div>
                      <ul className="list-disc space-y-0.5 pl-4 text-2xs text-slate-600 dark:text-slate-300">
                        {result.verifiedFacts.map((f: string, idx: number) => <li key={idx}>{f}</li>)}
                      </ul>
                    </div>
                  )}
                  {result.recommendations?.length > 0 && (
                    <div className="rounded-lg border border-slate-200 p-2.5 dark:border-white/10">
                      <div className="mb-1 text-2xs font-semibold text-slate-800 dark:text-slate-200">Recommendations</div>
                      <ul className="list-disc space-y-0.5 pl-4 text-2xs text-slate-600 dark:text-slate-300">
                        {result.recommendations.map((r: string, idx: number) => <li key={idx}>{r}</li>)}
                      </ul>
                    </div>
                  )}
                  {result.hypotheses?.length > 0 && (
                    <div className="rounded-lg border border-slate-200 p-2.5 dark:border-white/10">
                      <div className="mb-1 text-2xs font-semibold text-slate-800 dark:text-slate-200">Hypotheses to Verify</div>
                      <ul className="list-disc space-y-0.5 pl-4 text-2xs text-slate-600 dark:text-slate-300">
                        {result.hypotheses.map((h: string, idx: number) => <li key={idx}>{h}</li>)}
                      </ul>
                    </div>
                  )}
                  {result.evidenceLimitations?.length > 0 && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-2.5 dark:border-amber-700/40 dark:bg-amber-950/20">
                      <div className="mb-1 text-2xs font-semibold text-amber-800 dark:text-amber-200">Evidence Limitations</div>
                      <ul className="list-disc space-y-0.5 pl-4 text-2xs text-amber-900 dark:text-amber-100">
                        {result.evidenceLimitations.map((l: string, idx: number) => <li key={idx}>{l}</li>)}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {result.specialistFindings?.length > 0 && (
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {result.specialistFindings.map((sf: any) => (
                    <div key={sf.specialistId} className="rounded-lg border border-slate-200 p-2.5 dark:border-white/10">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-2xs font-semibold text-slate-900 dark:text-white">{sf.specialistName}</span>
                        <StatusBadge tone={sf.confidence === 'high' ? 'success' : sf.confidence === 'medium' ? 'warning' : 'danger'}>
                          {sf.confidence}
                        </StatusBadge>
                      </div>
                      <p className="mt-1 text-2xs text-slate-600 dark:text-slate-300">{sf.summary}</p>
                    </div>
                  ))}
                </div>
              )}

              {result.trace?.length > 0 && (
                <details className="rounded-lg border border-slate-200 p-2 text-2xs dark:border-white/10">
                  <summary className="cursor-pointer font-semibold text-slate-700 dark:text-slate-200">
                    Execution trace ({result.trace.length} steps)
                  </summary>
                  <div className="mt-1.5 space-y-0.5 font-mono text-2xs text-slate-500">
                    {result.trace.map((step: any, i: number) => (
                      <div key={i}>
                        P{step.phase} · {step.toolId} · {step.status} · {step.durationMs}ms
                      </div>
                    ))}
                  </div>
                </details>
              )}

              {result.warnings?.length > 0 && (
                <InlineAlert tone="warning">{result.warnings.join(' · ')}</InlineAlert>
              )}

              {result.suggestedActions?.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {result.suggestedActions.map((act: any) => (
                    <Button
                      key={act.target}
                      variant="secondary"
                      size="sm"
                      icon={<Workflow className="h-3.5 w-3.5" />}
                      onClick={() => onLaunchWorkflow(act.target)}
                    >
                      {act.label}
                    </Button>
                  ))}
                </div>
              )}

              {result.citations?.length > 0 && (
                <div className="flex flex-wrap gap-1.5 border-t border-slate-200 pt-3 dark:border-white/10">
                  <span className="self-center text-2xs font-medium text-slate-500">Sources:</span>
                  {result.citations.map((c: any, idx: number) =>
                    c.routeViewId && onNavigate ? (
                      <button
                        key={`${c.kind}-${c.id}-${idx}`}
                        type="button"
                        onClick={() => onNavigate(c.routeViewId)}
                        className="inline-flex items-center gap-1 rounded border border-brand-200 bg-brand-50 px-2 py-0.5 text-2xs text-brand-800 hover:bg-brand-100 dark:border-brand-500/30 dark:bg-brand-500/10 dark:text-brand-200"
                      >
                        {c.label}
                        <ExternalLink className="h-2.5 w-2.5" />
                      </button>
                    ) : (
                      <span
                        key={`${c.kind}-${c.id}-${idx}`}
                        className="inline-flex items-center rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-2xs text-slate-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300"
                      >
                        {c.label}
                      </span>
                    )
                  )}
                </div>
              )}
            </div>
          </Panel>

          {(result.tables || []).map((t: any, tIdx: number) => (
            <Panel key={`${t.title}-${tIdx}`} title={t.title} icon={<BarChart3 className="h-4 w-4 text-slate-500" />}>
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      {t.columns.map((col: string) => (
                        <th key={col}>{col}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {t.rows.map((row: Array<string | number>, rIdx: number) => (
                      <tr key={rIdx}>
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="text-xs">
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          ))}
        </div>
      )}

      <Panel
        title="Specialist agents"
        description="Nine domain specialists sharing the same RBAC enforcement, RLS isolation, tool registry, and audit log."
        icon={<Bot className="h-4 w-4 text-brand-600" />}
      >
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {specialists.map((sp) => (
            <div
              key={sp.id}
              className={`flex flex-col justify-between rounded-lg border p-3 ${
                selectedSpecialist === sp.id
                  ? 'border-brand-500 bg-brand-50/40 dark:border-brand-400 dark:bg-brand-500/10'
                  : 'border-slate-200 dark:border-white/10'
              }`}
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-white">{sp.name}</span>
                  <StatusBadge tone={sp.available ? 'success' : 'neutral'}>
                    {sp.available ? 'Ready' : 'Restricted'}
                  </StatusBadge>
                </div>
                <div className="text-2xs font-medium text-brand-700 dark:text-brand-300">{sp.domain}</div>
                <p className="text-2xs text-slate-500 dark:text-slate-400">{sp.description}</p>
              </div>
              {sp.available && sp.samplePrompts?.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setSelectedSpecialist(sp.id);
                      run(sp.samplePrompts[0], sp.authorizedToolIds);
                    }}
                  >
                    Run analysis
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
};

// ─── Execute: Multi-Step Controlled Workflows ──────────────────────────────

export const ExecuteTab: React.FC<{ onNotice: NoticeFn; pendingWorkflowType?: string | null; onConsumedPending?: () => void }> = ({
  onNotice,
  pendingWorkflowType,
  onConsumedPending,
}) => {
  const [catalog, setCatalog] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [activeRun, setActiveRun] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [cRes, rRes] = await Promise.all([aiApi.workflowCatalog(), aiApi.workflows()]);
      setCatalog(cRes.workflows || []);
      setRuns(rRes.runs || []);
    } catch (err: any) {
      onNotice(err?.message || 'Failed to load workflows', 'error');
    }
  }, [onNotice]);

  useEffect(() => {
    load();
  }, [load]);

  const start = useCallback(async (workflowType: string) => {
    setBusy(true);
    try {
      const res = await aiApi.startWorkflow({
        workflowType,
        idempotencyKey: `${workflowType}-${Math.floor(Date.now() / 5000)}`,
      });
      setActiveRun(res.run);
      onNotice(`Workflow "${res.run.title}" started (${res.run.status})`, 'success');
      await load();
    } catch (err: any) {
      onNotice(err?.message || 'Failed to start workflow', 'error');
    } finally {
      setBusy(false);
    }
  }, [load, onNotice]);

  useEffect(() => {
    if (pendingWorkflowType) {
      start(pendingWorkflowType);
      onConsumedPending?.();
    }
  }, [pendingWorkflowType, start, onConsumedPending]);

  const openRun = async (id: number) => {
    try {
      const res = await aiApi.workflowDetail(id);
      setActiveRun(res.run);
    } catch (err: any) {
      onNotice(err?.message || 'Failed to load workflow detail', 'error');
    }
  };

  const approveStep = async (runId: number, stepId: number) => {
    setBusy(true);
    try {
      const res = await aiApi.approveWorkflowStep(runId, stepId);
      setActiveRun(res.run);
      onNotice('Checkpoint approved — workflow resumed', 'success');
      await load();
    } catch (err: any) {
      onNotice(err?.message || 'Failed to approve step', 'error');
    } finally {
      setBusy(false);
    }
  };

  const rejectStep = async (runId: number, stepId: number) => {
    setBusy(true);
    try {
      const res = await aiApi.rejectWorkflowStep(runId, stepId, 'Rejected during checkpoint review');
      setActiveRun(res.run);
      onNotice('Workflow checkpoint rejected', 'warning');
      await load();
    } catch (err: any) {
      onNotice(err?.message || 'Failed to reject step', 'error');
    } finally {
      setBusy(false);
    }
  };

  const recoverRun = async (runId: number) => {
    setBusy(true);
    try {
      const res = await aiApi.recoverWorkflow(runId);
      setActiveRun(res.run);
      onNotice('Workflow recovered from last checkpoint', 'success');
      await load();
    } catch (err: any) {
      onNotice(err?.message || 'Recovery failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const retryRun = async (runId: number) => {
    setBusy(true);
    try {
      const res = await aiApi.retryWorkflow(runId);
      setActiveRun(res.run);
      onNotice('Retried failed workflow steps');
      await load();
    } catch (err: any) {
      onNotice(err?.message || 'Retry failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const cancelRun = async (runId: number) => {
    setBusy(true);
    try {
      const res = await aiApi.cancelWorkflow(runId);
      setActiveRun(res.run);
      onNotice('Workflow cancelled');
      await load();
    } catch (err: any) {
      onNotice(err?.message || 'Cancel failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Panel
        title="Multi-step workflow execution"
        description="Orchestrates cross-department tasks with idempotency keys, approval checkpoints, failure retry, and full audit history."
        icon={<Workflow className="h-4 w-4 text-brand-600" />}
        actions={
          <Button variant="secondary" size="sm" onClick={load} icon={<RefreshCw className="h-3.5 w-3.5" />}>
            Refresh
          </Button>
        }
      >
        <div className="grid gap-3 md:grid-cols-3">
          {catalog.map((w) => (
            <div key={w.type} className="flex flex-col justify-between rounded-lg border border-slate-200 p-3 dark:border-white/10">
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-white">{w.title}</span>
                  <StatusBadge tone="info">{w.defaultAuthority}</StatusBadge>
                </div>
                <p className="text-2xs text-slate-500">{w.description}</p>
                <div className="text-2xs text-slate-400">{w.steps?.length || 0} controlled steps</div>
              </div>
              <div className="mt-3">
                <Button variant="primary" size="sm" disabled={busy} onClick={() => start(w.type)} icon={<Play className="h-3.5 w-3.5" />}>
                  Run workflow
                </Button>
              </div>
            </div>
          ))}
        </div>
      </Panel>

      {activeRun && (
        <Panel
          title={`Run #${activeRun.id}: ${activeRun.title}`}
          description={`Status: ${activeRun.status} · Authority: ${activeRun.authorityLevel}${activeRun.recoveryCheckpoint ? ` · Checkpoint: ${activeRun.recoveryCheckpoint}` : ''}${activeRun.failureClass ? ` · Failure: ${activeRun.failureClass}` : ''}${activeRun.evidenceHash ? ` · Digest: ${activeRun.evidenceHash.slice(0, 12)}` : ''}`}
          icon={<Workflow className="h-4 w-4 text-brand-600" />}
          actions={
            <div className="flex gap-2">
              {['failed', 'partially_completed'].includes(activeRun.status) && (
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => retryRun(activeRun.id)} icon={<RotateCcw className="h-3.5 w-3.5" />}>
                  Retry failed
                </Button>
              )}
              {['executing', 'failed', 'partially_completed'].includes(activeRun.status) && (
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => recoverRun(activeRun.id)} icon={<RefreshCw className="h-3.5 w-3.5" />}>
                  Recover
                </Button>
              )}
              {!['completed', 'cancelled', 'rejected'].includes(activeRun.status) && (
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => cancelRun(activeRun.id)} icon={<XCircle className="h-3.5 w-3.5" />}>
                  Cancel
                </Button>
              )}
            </div>
          }
        >
          <div className="space-y-2.5">
            {(activeRun.steps || []).map((s: any) => (
              <div key={s.id} className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-white">
                      {s.stepOrder}. {s.title}
                    </div>
                    <div className="text-2xs text-slate-500">
                      {s.agentName} · authority: {s.authorityLevel}
                      {s.requiresApproval ? ' · approval checkpoint' : ''}
                      {s.durationMs != null ? ` · ${s.durationMs}ms` : ''}
                      {s.failureClass ? ` · class: ${s.failureClass}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge tone={statusTone(s.status)}>{s.status}</StatusBadge>
                    {s.requiresApproval && s.status === 'prepared' && (
                      <>
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={busy}
                          onClick={() => approveStep(activeRun.id, s.id)}
                          icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                        >
                          Approve &amp; Continue
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => rejectStep(activeRun.id, s.id)}
                          icon={<XCircle className="h-3.5 w-3.5" />}
                        >
                          Reject
                        </Button>
                      </>
                    )}
                  </div>
                </div>
                {s.output?.summary && (
                  <p className="mt-2 text-xs text-slate-700 dark:text-slate-300">{s.output.summary}</p>
                )}
                {s.error && <InlineAlert tone="error">{s.error}</InlineAlert>}
              </div>
            ))}
          </div>
        </Panel>
      )}

      <Panel title="Recent workflow runs" icon={<CalendarClock className="h-4 w-4 text-slate-500" />}>
        {runs.length === 0 ? (
          <p className="py-4 text-center text-xs text-slate-500">No workflow runs recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Run</th>
                  <th>Workflow</th>
                  <th>Status</th>
                  <th>Created</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="text-xs font-mono">#{r.id}</td>
                    <td className="text-xs">{r.title}</td>
                    <td><StatusBadge tone={statusTone(r.status)}>{r.status}</StatusBadge></td>
                    <td className="text-xs text-slate-500">{new Date(r.createdAt).toLocaleString()}</td>
                    <td>
                      <Button variant="secondary" size="sm" onClick={() => openRun(r.id)}>Inspect</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
};

// ─── Forecast: Deterministic Statistical Forecasts ─────────────────────────

export const ForecastTab: React.FC<{ onNotice: NoticeFn }> = ({ onNotice }) => {
  const [data, setData] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await aiApi.forecastSummary();
      setData(res);
    } catch (err: any) {
      onNotice(err?.message || 'Unable to load forecasts', 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotice]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-4">
      <Panel
        title="Predictive intelligence (90-day statistical forecasts)"
        description="Deterministic cash-flow, demand, and machine-efficiency models — never invented by a language model."
        icon={<TrendingUp className="h-4 w-4 text-brand-600" />}
        actions={
          <Button variant="secondary" size="sm" onClick={load} disabled={loading} icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}>
            Refresh
          </Button>
        }
      >
        {loading ? (
          <p className="text-xs text-slate-500">Computing forecasts…</p>
        ) : !data ? (
          <InlineAlert tone="warning">Forecasts require BI read access and historical ERP records.</InlineAlert>
        ) : (
          <div className="space-y-4">
            <p className="text-xs text-slate-700 dark:text-slate-300">{data.summary}</p>
            {data.warnings?.length > 0 && <InlineAlert tone="warning">{data.warnings.join(' · ')}</InlineAlert>}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {(data.kpis || []).map((k: any, idx: number) => (
                <StatCard
                  key={`${k.label}-${idx}`}
                  label={k.label}
                  value={k.value}
                  hint={k.detail}
                  tone={k.tone === 'danger' ? 'rose' : k.tone === 'success' ? 'emerald' : 'blue'}
                />
              ))}
            </div>
            {(data.tables || []).map((t: any, idx: number) => (
              <div key={idx} className="overflow-x-auto">
                <div className="mb-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">{t.title}</div>
                <table className="data-table">
                  <thead>
                    <tr>{t.columns.map((c: string) => <th key={c}>{c}</th>)}</tr>
                  </thead>
                  <tbody>
                    {t.rows.map((row: Array<string | number>, rIdx: number) => (
                      <tr key={rIdx}>{row.map((cell, cIdx) => <td key={cIdx} className="text-xs">{cell}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
            {data.data?.forecastPeriod && (
              <div className="flex flex-wrap items-center gap-2 text-2xs text-slate-600 dark:text-slate-300">
                <span>
                  Forecast window: {data.data.forecastPeriod.startDate} to {data.data.forecastPeriod.endDate} ({data.data.forecastPeriod.horizonDays}d)
                </span>
                {data.data.historicalCoverage && (
                  <span>
                    · History: {data.data.historicalCoverage.daysCovered}d ({data.data.historicalCoverage.invoiceRecords} invoice(s))
                  </span>
                )}
                {data.data.uncertainty && (
                  <StatusBadge tone={data.data.uncertainty === 'low' ? 'success' : data.data.uncertainty === 'medium' ? 'warning' : 'danger'}>
                    uncertainty: {data.data.uncertainty}
                  </StatusBadge>
                )}
                {data.data.sufficientData === false && (
                  <StatusBadge tone="warning">limited data</StatusBadge>
                )}
              </div>
            )}
            {(data.data?.assumptions?.length > 0 || data.data?.limitations?.length > 0) && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-2xs text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-300">
                <div className="mb-1 flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                  Model Assumptions &amp; Limitations
                </div>
                <ul className="list-disc space-y-0.5 pl-4">
                  {(data.data.assumptions || []).map((a: string) => <li key={a}>{a}</li>)}
                  {(data.data.limitations || []).map((l: string) => <li key={l}>{l}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
};

// ─── Automate: Recurring Briefings & Monitors ──────────────────────────────

export const AutomateTab: React.FC<{ onNotice: NoticeFn }> = ({ onNotice }) => {
  const [catalog, setCatalog] = useState<any[]>([]);
  const [events, setEvents] = useState<string[]>([]);
  const [automations, setAutomations] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [selectedType, setSelectedType] = useState('daily_briefing');
  const [frequency, setFrequency] = useState('daily');
  const [triggerEvent, setTriggerEvent] = useState('invoice.overdue');
  const [dedupWindowMinutes, setDedupWindowMinutes] = useState(60);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [cRes, aRes, rRes] = await Promise.all([
        aiApi.automationCatalog(),
        aiApi.automations(),
        aiApi.automationRuns(),
      ]);
      setCatalog(cRes.catalog || []);
      setEvents(cRes.events || ['invoice.overdue', 'bill.created', 'bill.anomaly', 'inventory.low_stock', 'job.delayed', 'ocr.needs_review']);
      setAutomations(aRes.automations || []);
      setRuns(rRes.runs || []);
    } catch (err: any) {
      onNotice(err?.message || 'Failed to load automations', 'error');
    }
  }, [onNotice]);

  useEffect(() => {
    load();
  }, [load]);

  const create = async () => {
    setBusy(true);
    try {
      await aiApi.createAutomation({
        automationType: selectedType,
        frequency,
        triggerEvent: frequency === 'event' ? triggerEvent : null,
        dedupWindowMinutes,
      });
      onNotice('Automation scheduled', 'success');
      await load();
    } catch (err: any) {
      onNotice(err?.message || 'Failed to create automation', 'error');
    } finally {
      setBusy(false);
    }
  };

  const togglePause = async (auto: any) => {
    setBusy(true);
    try {
      await aiApi.updateAutomation(auto.id, { paused: !auto.pausedAt });
      onNotice(auto.pausedAt ? 'Automation resumed' : 'Automation paused');
      await load();
    } catch (err: any) {
      onNotice(err?.message || 'Failed to update automation', 'error');
    } finally {
      setBusy(false);
    }
  };

  const runNow = async (auto: any) => {
    setBusy(true);
    try {
      const res = await aiApi.runAutomation(auto.id);
      onNotice(res.status === 'completed' ? `Ran "${auto.name}" successfully` : res.error || 'Run failed', res.status === 'completed' ? 'success' : 'error');
      await load();
    } catch (err: any) {
      onNotice(err?.message || 'Manual run failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (auto: any) => {
    setBusy(true);
    try {
      await aiApi.deleteAutomation(auto.id);
      onNotice('Automation deleted');
      await load();
    } catch (err: any) {
      onNotice(err?.message || 'Only administrators can delete automations', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Panel
        title="Schedule recurring intelligence"
        description="Configure proactive briefings and monitors executed by the tenant scheduler with full history and pause controls."
        icon={<CalendarClock className="h-4 w-4 text-brand-600" />}
      >
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[240px] flex-1">
            <label className="mb-1 block text-2xs font-medium text-slate-600 dark:text-slate-300">Automation</label>
            <select
              value={selectedType}
              onChange={(e) => setSelectedType(e.target.value)}
              className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              {catalog.map((c) => (
                <option key={c.type} value={c.type}>{c.label}</option>
              ))}
            </select>
          </div>
          <div className="w-36">
            <label className="mb-1 block text-2xs font-medium text-slate-600 dark:text-slate-300">Frequency</label>
            <select
              value={frequency}
              onChange={(e) => setFrequency(e.target.value)}
              className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="hourly">Hourly</option>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
              <option value="event">Event-triggered</option>
              <option value="manual">Manual only</option>
            </select>
          </div>
          {frequency === 'event' && (
            <div className="w-44">
              <label className="mb-1 block text-2xs font-medium text-slate-600 dark:text-slate-300">Trigger event</label>
              <select
                value={triggerEvent}
                onChange={(e) => setTriggerEvent(e.target.value)}
                className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-900"
              >
                {events.map((ev) => (
                  <option key={ev} value={ev}>{ev}</option>
                ))}
              </select>
            </div>
          )}
          <div className="w-28">
            <label className="mb-1 block text-2xs font-medium text-slate-600 dark:text-slate-300">Dedup (min)</label>
            <input
              type="number"
              min={0}
              max={10080}
              value={dedupWindowMinutes}
              onChange={(e) => setDedupWindowMinutes(Number(e.target.value) || 0)}
              className="h-8 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <Button variant="primary" size="sm" disabled={busy} onClick={create} icon={<Sparkles className="h-3.5 w-3.5" />}>
            Add automation
          </Button>
        </div>
      </Panel>

      <Panel title="Configured automations" icon={<Bot className="h-4 w-4 text-slate-500" />}>
        {automations.length === 0 ? (
          <p className="py-4 text-center text-xs text-slate-500">No recurring automations configured yet.</p>
        ) : (
          <div className="space-y-2.5">
            {automations.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 dark:border-white/10">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-slate-900 dark:text-white">{a.name}</span>
                    <StatusBadge tone={a.pausedAt ? 'warning' : a.enabled ? 'success' : 'neutral'}>
                      {a.pausedAt ? 'paused' : a.frequency}
                    </StatusBadge>
                    {a.triggerEvent && <StatusBadge tone="info">{a.triggerEvent}</StatusBadge>}
                    {a.lastStatus && <StatusBadge tone={statusTone(a.lastStatus)}>last: {a.lastStatus}</StatusBadge>}
                    {Number(a.failureCount || 0) > 0 && (
                      <StatusBadge tone="danger">failures: {a.failureCount}</StatusBadge>
                    )}
                  </div>
                  <div className="text-2xs text-slate-500">
                    {a.description}
                    {a.dedupWindowMinutes != null ? ` · Dedup: ${a.dedupWindowMinutes}m` : ''}
                    {a.nextRunAt ? ` · Next run: ${new Date(a.nextRunAt).toLocaleString()}` : ''}
                  </div>
                </div>
                <div className="flex gap-1.5">
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => runNow(a)} icon={<Play className="h-3.5 w-3.5" />}>Run now</Button>
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => togglePause(a)} icon={a.pausedAt ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}>
                    {a.pausedAt ? 'Resume' : 'Pause'}
                  </Button>
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => remove(a)} icon={<Trash2 className="h-3.5 w-3.5 text-rose-500" />}>
                    Delete
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>

      <Panel title="Execution history" icon={<CalendarClock className="h-4 w-4 text-slate-500" />}>
        {runs.length === 0 ? (
          <p className="py-4 text-center text-xs text-slate-500">No automation runs recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Automation</th>
                  <th>Trigger</th>
                  <th>Status</th>
                  <th>Summary / Error</th>
                  <th>Started</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="text-xs font-medium">{r.automationName}</td>
                    <td className="text-xs">{r.triggerSource}</td>
                    <td><StatusBadge tone={statusTone(r.status)}>{r.status}</StatusBadge></td>
                    <td className="max-w-[360px] truncate text-xs text-slate-600 dark:text-slate-300">{r.error || r.summary || '—'}</td>
                    <td className="text-xs text-slate-500 whitespace-nowrap">{new Date(r.startedAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
};
