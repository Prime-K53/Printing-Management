import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Sparkles,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Send,
  Plus,
  Trash2,
  RefreshCw,
  Settings,
  Receipt,
  Cpu,
  Wallet,
  ListChecks,
  MessageSquare,
  Loader2,
  KeyRound,
  Search,
  Workflow,
  TrendingUp,
  CalendarClock,
  LayoutDashboard,
  ClipboardList,
} from 'lucide-react';
import {
  aiApi,
  AiAnomaly,
  AiBudget,
  AiCitation,
  AiConfig,
  AiConversation,
  AiMessage,
  AiVerifiedClaim,
  AiProposedAction,
} from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';

type ChatMessage = AiMessage & {
  claims?: AiVerifiedClaim[];
  abstained?: boolean;
  explanation?: string | null;
  asOf?: string;
  domain?: string;
};
import { Button, InlineAlert, PageHeader, PageShell, Panel, StatCard, StatusBadge, Tabs } from '../common/ui';
import { appDialog } from '../../design-system';
import { AnalyseTab, AutomateTab, ExecuteTab, ForecastTab } from './ai/PrimeIntelligenceTabs';
import { EnterpriseDashboardTab } from './ai/EnterpriseDashboardTab';
import { ActionCentreTab } from './ai/ActionCentreTab';

type Tab = 'overview' | 'action-centre' | 'chat' | 'analyse' | 'anomalies' | 'execute' | 'forecast' | 'automate' | 'actions' | 'settings';

function formatEvidence(evidence: unknown): string {
  if (evidence == null) return '';
  if (typeof evidence === 'string') return evidence;
  try {
    return JSON.stringify(evidence, null, 2);
  } catch {
    return String(evidence);
  }
}

/**
 * Prime Intelligence — unified enterprise AI intelligence & automation workspace.
 * Combines grounded conversational AI, cross-module specialist analysis,
 * proactive anomaly monitoring, multi-step workflow execution, statistical
 * forecasts, recurring automations, maker-checker actions, and audit controls.
 */
export const AiAgentView: React.FC = () => {
  const accounting = useAccounting() as any;
  const { setIsOcrScannerOpen, triggerShortcutNotice } = accounting;
  const setCurrentView: ((v: string) => void) | undefined = accounting?.setCurrentView;
  const [tab, setTab] = useState<Tab>('chat');
  const [pendingWorkflowType, setPendingWorkflowType] = useState<string | null>(null);
  const [actionCentreHub, setActionCentreHub] = useState<string | undefined>(undefined);

  const launchWorkflow = useCallback((workflowType: string) => {
    setPendingWorkflowType(workflowType);
    setTab('execute');
  }, []);

  const openActionCentre = useCallback((hub?: string) => {
    setActionCentreHub(hub);
    setTab('action-centre');
  }, []);

  return (
    <PageShell>
      <PageHeader
        title="Prime Intelligence"
        subtitle="Cross-module business intelligence, printing & financial analysis, proactive monitoring, statistical forecasts, recurring automations, and maker-checker workflow execution."
        icon={<Sparkles className="h-5 w-5" strokeWidth={1.75} />}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setIsOcrScannerOpen(true)}
            icon={<Receipt className="h-3.5 w-3.5" />}
          >
            Launch Receipt OCR Scanner
          </Button>
        }
      />

      <Tabs
        ariaLabel="Prime Intelligence sections"
        value={tab}
        onChange={(id) => setTab(id as Tab)}
        tabs={[
          { id: 'overview', label: 'Overview', icon: <LayoutDashboard className="h-3.5 w-3.5" /> },
          { id: 'action-centre', label: 'Action Centre', icon: <ClipboardList className="h-3.5 w-3.5" /> },
          { id: 'chat', label: 'Ask & Chat', icon: <MessageSquare className="h-3.5 w-3.5" /> },
          { id: 'analyse', label: 'Analyse', icon: <Search className="h-3.5 w-3.5" /> },
          { id: 'anomalies', label: 'Monitor', icon: <ShieldAlert className="h-3.5 w-3.5" /> },
          { id: 'execute', label: 'Execute', icon: <Workflow className="h-3.5 w-3.5" /> },
          { id: 'forecast', label: 'Forecast', icon: <TrendingUp className="h-3.5 w-3.5" /> },
          { id: 'automate', label: 'Automate', icon: <CalendarClock className="h-3.5 w-3.5" /> },
          { id: 'actions', label: 'Approvals', icon: <ListChecks className="h-3.5 w-3.5" /> },
          { id: 'settings', label: 'Configuration', icon: <Settings className="h-3.5 w-3.5" /> },
        ]}
      />

      {tab === 'overview' && (
        <EnterpriseDashboardTab
          onNotice={triggerShortcutNotice}
          onOpenActionCentre={openActionCentre}
          onNavigate={setCurrentView}
        />
      )}
      {tab === 'action-centre' && (
        <ActionCentreTab
          onNotice={triggerShortcutNotice}
          onNavigate={setCurrentView}
          initialHub={actionCentreHub}
        />
      )}
      {tab === 'chat' && <ChatTab onNotice={triggerShortcutNotice} onConfigure={() => setTab('settings')} />}
      {tab === 'analyse' && (
        <AnalyseTab
          onNotice={triggerShortcutNotice}
          onNavigate={setCurrentView}
          onLaunchWorkflow={launchWorkflow}
        />
      )}
      {tab === 'anomalies' && <AnomaliesTab onNotice={triggerShortcutNotice} />}
      {tab === 'execute' && (
        <ExecuteTab
          onNotice={triggerShortcutNotice}
          pendingWorkflowType={pendingWorkflowType}
          onConsumedPending={() => setPendingWorkflowType(null)}
        />
      )}
      {tab === 'forecast' && <ForecastTab onNotice={triggerShortcutNotice} />}
      {tab === 'automate' && <AutomateTab onNotice={triggerShortcutNotice} />}
      {tab === 'actions' && <ActionsTab onNotice={triggerShortcutNotice} />}
      {tab === 'settings' && <SettingsTab onNotice={triggerShortcutNotice} />}
    </PageShell>
  );
};

// ─── Chat ──────────────────────────────────────────────────────────────────

const ChatTab: React.FC<{
  onNotice: (msg: string, tone?: any) => void;
  onConfigure: () => void;
}> = ({ onNotice, onConfigure }) => {
  const [config, setConfig] = useState<AiConfig | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const ready = Boolean(config?.enabled && config?.hasApiKey && config?.provider && config?.modelName);

  const loadConfig = useCallback(async () => {
    setConfigLoading(true);
    try {
      const res = await aiApi.config();
      setConfig(res.config ?? null);
    } catch (err: any) {
      setError(err?.message || 'Failed to load AI configuration');
    } finally {
      setConfigLoading(false);
    }
  }, []);

  const loadConversations = useCallback(async () => {
    try {
      const res = await aiApi.conversations();
      setConversations(res.conversations || []);
    } catch {
      /* non-fatal */
    }
  }, []);

  useEffect(() => {
    loadConfig();
    loadConversations();
  }, [loadConfig, loadConversations]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, sending]);

  const loadMessages = async (id: number) => {
    setActiveId(id);
    setError(null);
    try {
      const res = await aiApi.messages(id);
      setMessages(res.messages || []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load conversation');
    }
  };

  const newConversation = async () => {
    try {
      const res = await aiApi.createConversation('New conversation');
      setActiveId(res.conversation.id);
      setMessages([]);
      await loadConversations();
    } catch (err: any) {
      onNotice(err?.message || 'Failed to start conversation', 'error');
    }
  };

  const removeConversation = async (id: number) => {
    const confirmed = await appDialog.confirm({
      title: 'Delete Conversation',
      message: 'Delete this conversation and all its messages?',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await aiApi.deleteConversation(id);
      if (activeId === id) {
        setActiveId(null);
        setMessages([]);
      }
      await loadConversations();
      onNotice('Conversation deleted');
    } catch (err: any) {
      onNotice(err?.message || 'Failed to delete conversation', 'error');
    }
  };

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || sending) return;
    if (!ready) {
      // The question stays in the box so it is not lost while the provider is
      // being configured; explain why nothing was sent instead of failing silently.
      const message =
        'AI is not configured yet. Add a provider, model and API key in Configuration to get answers.';
      setError(message);
      onNotice(message, 'error');
      return;
    }
    setSending(true);
    setError(null);
    setInput('');
    try {
      const res = await aiApi.chat({
        message: text,
        conversationId: activeId ?? undefined,
      });
      setActiveId(res.conversationId);
      setMessages(prev => [...prev, res.message, res.response]);
      await loadConversations();
    } catch (err: any) {
      setError(err?.message || 'The AI request failed');
      setInput(text);
      onNotice(err?.message || 'The AI request failed', 'error');
    } finally {
      setSending(false);
    }
  };

  if (configLoading) {
    return <div className="p-6 text-sm text-slate-500">Loading AI configuration…</div>;
  }

  return (
    <div className="space-y-4">
      {!ready && (
        <InlineAlert tone="warning">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              No AI provider is configured yet. Set an API key, provider and model to enable
              record-grounded answers — you can still type your question below.
            </span>
            <button type="button" onClick={onConfigure} className="btn btn-secondary py-1.5 text-xs">
              <Settings className="h-3.5 w-3.5" />
              Configure provider
            </button>
          </div>
        </InlineAlert>
      )}

      {ready && config && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs dark:border-white/[0.07] dark:bg-slate-900">
          <StatusBadge tone="success">
            <Cpu className="mr-1 inline h-3 w-3" />
            {config.provider} · {config.modelName}
          </StatusBadge>
          <span className="text-slate-500 dark:text-slate-400">
            Financial figures are verified against authoritative records and shown with claim-level
            citations; anything unverified is labelled as such.
          </span>
        </div>
      )}

      {error && (
        <InlineAlert tone="error" onDismiss={() => setError(null)}>
          {error}
        </InlineAlert>
      )}

      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <Panel
          title="Conversations"
          icon={<MessageSquare className="h-4 w-4 text-brand-600" />}
          bodyClassName="p-3"
          actions={
            <button
              type="button"
              onClick={newConversation}
              className="btn btn-secondary px-2 py-1 text-2xs"
            >
              <Plus className="h-3 w-3" />
              New
            </button>
          }
        >
          {conversations.length === 0 ? (
            <p className="px-1 py-3 text-xs text-slate-500">No conversations yet.</p>
          ) : (
            <ul className="space-y-1">
              {conversations.map(c => (
                <li key={c.id}>
                  <div
                    className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 ${
                      activeId === c.id
                        ? 'bg-brand-50 dark:bg-brand-500/10'
                        : 'hover:bg-slate-100 dark:hover:bg-white/[0.05]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => loadMessages(c.id)}
                      className="min-w-0 flex-1 truncate text-left text-xs font-medium text-slate-700 dark:text-slate-200"
                    >
                      {c.title || `Conversation #${c.id}`}
                    </button>
                    <button
                      type="button"
                      onClick={() => removeConversation(c.id)}
                      title="Delete"
                      className="shrink-0 text-slate-400 opacity-0 transition-opacity hover:text-rose-600 group-hover:opacity-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel
          title={activeId ? `Conversation #${activeId}` : 'New conversation'}
          icon={<Sparkles className="h-4 w-4 text-amber-500" />}
          bodyClassName="p-0"
        >
          <div
            ref={scrollRef}
            className="max-h-[420px] min-h-[280px] space-y-4 overflow-y-auto p-5"
          >
            {messages.length === 0 && !sending && (
              <p className="py-10 text-center text-xs text-slate-500">
                Ask about profit, cash flow, receivables, payables, stock, wastage,
                delayed jobs or anomalies. Answers cite the records they used.
              </p>
            )}
            {messages.map(m => (
              <ChatBubble key={m.id} message={m} />
            ))}
            {sending && (
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                Thinking over your records…
              </div>
            )}
          </div>

          <form
            onSubmit={send}
            className="flex items-end gap-2 border-t border-slate-200 p-3 dark:border-white/[0.07]"
          >
            <textarea
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send(e as any);
                }
              }}
              rows={2}
              disabled={sending}
              placeholder={
                ready ? 'Ask a question…' : 'Ask a question (configure an AI provider to get answers)'
              }
              className="min-h-[52px] flex-1 resize-none rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="btn btn-primary h-[52px]"
            >
              <Send className="h-4 w-4" />
              Send
            </button>
          </form>
        </Panel>
      </div>
    </div>
  );
};

const ChatBubble: React.FC<{ message: ChatMessage }> = ({ message }) => {
  const isUser = message.role === 'user';
  const claims = message.claims || [];

  return (
    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div
        className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm ${
          isUser
            ? 'bg-brand-600 text-white'
            : 'border border-slate-200 bg-slate-50 text-slate-800 dark:border-white/[0.07] dark:bg-slate-900 dark:text-slate-200'
        }`}
      >
        <pre className="whitespace-pre-wrap break-words font-sans leading-relaxed">
          {message.content}
        </pre>
        {claims.length > 0 && (
          <div className="mt-2 space-y-1.5 border-t border-slate-200 pt-2 dark:border-white/[0.07]">
            <div className="text-2xs font-semibold uppercase tracking-wide text-emerald-600">
              Verified from authoritative records
            </div>
            {claims.map((c, i) => (
              <div
                key={`claim-${i}`}
                className="rounded bg-emerald-50 px-2 py-1 text-2xs text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
              >
                <div>{c.explanation || `${c.metric} = ${c.amount}`}</div>
                <div className="mt-0.5 flex flex-wrap gap-1">
                  {c.citations.map((ct, j) => (
                    <span
                      key={`cit-${i}-${j}`}
                      className="rounded bg-white px-1.5 py-0.5 font-mono text-2xs text-slate-600 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-white/10"
                      title={`${ct.kind} #${ct.id}`}
                    >
                      {ct.kind} #{ct.id} · {ct.label}
                    </span>
                  ))}
                </div>
              </div>
            ))}
            {message.explanation && (
              <div className="text-2xs text-slate-400">
                AI explanation (not independently verified).
              </div>
            )}
          </div>
        )}
        {!isUser && message.abstained && claims.length === 0 && (
          <div className="mt-1 text-2xs text-amber-600">Not verified from records.</div>
        )}
        {message.tokenCount != null && (
          <div
            className={`mt-1.5 text-2xs ${
              isUser ? 'text-slate-300' : 'text-slate-400'
            }`}
          >
            {message.tokenCount} tokens
          </div>
        )}
      </div>
    </div>
  );
};

// ─── Anomalies ─────────────────────────────────────────────────────────────

const AnomaliesTab: React.FC<{ onNotice: (m: string, t?: any) => void }> = ({ onNotice }) => {
  const [alerts, setAlerts] = useState<AiAnomaly[]>([]);
  const [loading, setLoading] = useState(true);
  const [detecting, setDetecting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await aiApi.anomalies();
      setAlerts(res.alerts || []);
    } catch (err: any) {
      onNotice(err?.message || 'Failed to load anomalies', 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotice]);

  useEffect(() => {
    load();
  }, [load]);

  const detect = async () => {
    setDetecting(true);
    try {
      const res = await aiApi.detectAnomalies();
      setAlerts(res.alerts || []);
      onNotice(`Detected ${res.alerts?.length || 0} anomal${(res.alerts?.length || 0) === 1 ? 'y' : 'ies'}`);
    } catch (err: any) {
      onNotice(err?.message || 'Anomaly detection failed', 'error');
    } finally {
      setDetecting(false);
    }
  };

  const active = useMemo(
    () => alerts.filter(a => a.status === 'open' || a.status === 'acknowledged'),
    [alerts]
  );
  const [busyId, setBusyId] = useState<number | null>(null);

  const setStatus = async (id: number, status: 'acknowledged' | 'resolved') => {
    setBusyId(id);
    try {
      await aiApi.setAnomalyStatus(id, status);
      onNotice(status === 'resolved' ? 'Anomaly resolved' : 'Anomaly acknowledged');
      await load();
    } catch (err: any) {
      onNotice(err?.message || 'Failed to update anomaly', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const tone = (severity: string) =>
    severity === 'critical' || severity === 'high'
      ? 'danger'
      : severity === 'warning' || severity === 'medium'
      ? 'warning'
      : 'info';

  return (
    <Panel
      title="Anomaly alerts"
      description="Rule-based checks over your own records. Detection runs server-side and never sends data to a provider."
      icon={<ShieldAlert className="h-4 w-4 text-amber-500" />}
      actions={
        <>
          <button type="button" onClick={load} disabled={loading} className="btn btn-secondary py-1.5 text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button type="button" onClick={detect} disabled={detecting} className="btn btn-primary py-1.5 text-xs">
            <Sparkles className="h-3.5 w-3.5" />
            {detecting ? 'Detecting…' : 'Run detection'}
          </button>
        </>
      }
    >
      {loading ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : active.length === 0 ? (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800 dark:border-emerald-500/20 dark:bg-emerald-500/10 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4" />
          No open anomalies. Run detection to re-check your records.
        </div>
      ) : (
        <div className="space-y-3">
          {active.map(a => (
            <div
              key={a.id}
              className="rounded-xl border border-slate-200 p-4 dark:border-white/[0.07]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle
                    className={`h-4 w-4 ${
                      a.severity === 'critical' || a.severity === 'high'
                        ? 'text-rose-500'
                        : 'text-amber-500'
                    }`}
                  />
                  <span className="text-sm font-semibold text-slate-900 dark:text-white">
                    {a.description}
                  </span>
                </div>
                <StatusBadge tone={tone(a.severity)}>{a.anomalyType}</StatusBadge>
              </div>
              {a.impactSummary && (
                <p className="mt-2 text-xs text-slate-700 dark:text-slate-300">
                  <span className="font-semibold">Impact:</span> {a.impactSummary}
                </p>
              )}
              {a.recommendedAction && (
                <p className="mt-1 text-xs text-brand-700 dark:text-brand-300">
                  <span className="font-semibold">Recommended:</span> {a.recommendedAction}
                </p>
              )}
              {a.evidence != null && (
                <pre className="mt-2 overflow-x-auto rounded-lg bg-slate-50 p-2 font-mono text-2xs text-slate-600 dark:bg-slate-900 dark:text-slate-400">
                  {formatEvidence(a.evidence)}
                </pre>
              )}
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <div className="text-2xs text-slate-400">
                  {new Date(a.lastSeenAt || a.createdAt).toLocaleString()}
                  {a.occurrenceCount && a.occurrenceCount > 1 ? ` · seen ${a.occurrenceCount}×` : ''}
                </div>
                <div className="flex gap-2">
                  {a.status === 'open' && (
                    <button
                      type="button"
                      onClick={() => setStatus(a.id, 'acknowledged')}
                      disabled={busyId === a.id}
                      className="btn btn-secondary py-1.5 text-xs"
                    >
                      Acknowledge
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setStatus(a.id, 'resolved')}
                    disabled={busyId === a.id}
                    className="btn btn-primary py-1.5 text-xs"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Resolve
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
};

// ─── Proposed actions ──────────────────────────────────────────────────────

const ActionsTab: React.FC<{ onNotice: (m: string, t?: any) => void }> = ({ onNotice }) => {
  const [actions, setActions] = useState<AiProposedAction[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await aiApi.actions();
      setActions(res.actions || []);
    } catch (err: any) {
      onNotice(err?.message || 'Failed to load proposed actions', 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotice]);

  useEffect(() => {
    load();
  }, [load]);

  const act = async (id: number, kind: 'approve' | 'reject' | 'execute') => {
    setBusyId(id);
    try {
      if (kind === 'approve') {
        await aiApi.setActionStatus(id, 'approved');
        onNotice('Action approved — ready to execute');
      } else if (kind === 'reject') {
        await aiApi.setActionStatus(id, 'rejected');
        onNotice('Action rejected');
      } else {
        const confirmed = await appDialog.confirm({
          title: 'Execute Approved Action',
          message: 'Execute this action? It will post directly to the general ledger.',
          confirmLabel: 'Execute & Post',
          tone: 'amber',
        });
        if (!confirmed) return;
        await aiApi.executeAction(id);
        onNotice('Action executed and posted');
      }
      await load();
    } catch (err: any) {
      onNotice(err?.message || `Failed to ${kind} action`, 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Panel
      title="Proposed actions"
      description="The assistant never posts on its own. A financial action must be approved and then executed explicitly, and only through the accounting services."
      icon={<ListChecks className="h-4 w-4 text-indigo-500" />}
      actions={
        <button type="button" onClick={load} disabled={loading} className="btn btn-secondary py-1.5 text-xs">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      }
    >
      {loading ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : actions.length === 0 ? (
        <p className="py-6 text-center text-xs text-slate-500">
          No proposed actions. Actions appear here when the assistant suggests a change.
        </p>
      ) : (
        <div className="space-y-3">
          {actions.map(a => (
            <div key={a.id} className="rounded-xl border border-slate-200 p-4 dark:border-white/[0.07]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-900 dark:text-white">
                    {a.description}
                  </span>
                  <StatusBadge tone="neutral">{a.actionType}</StatusBadge>
                </div>
                <StatusBadge
                  tone={
                    a.status === 'executed' || a.status === 'approved'
                      ? 'success'
                      : a.status === 'rejected'
                      ? 'danger'
                      : 'warning'
                  }
                >
                  {a.status}
                </StatusBadge>
              </div>
              <pre className="mt-2 overflow-x-auto rounded-lg bg-slate-50 p-2 font-mono text-2xs text-slate-600 dark:bg-slate-900 dark:text-slate-400">
                {JSON.stringify(a.parameters, null, 2)}
              </pre>
              {a.status === 'pending' && (
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    onClick={() => act(a.id, 'approve')}
                    disabled={busyId === a.id}
                    className="btn btn-secondary py-1.5 text-xs"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => act(a.id, 'reject')}
                    disabled={busyId === a.id}
                    className="btn btn-secondary py-1.5 text-xs"
                  >
                    <XCircle className="h-3.5 w-3.5 text-rose-600" />
                    Reject
                  </button>
                </div>
              )}
              {a.status === 'approved' && (
                <div className="mt-3">
                  <button
                    type="button"
                    onClick={() => act(a.id, 'execute')}
                    disabled={busyId === a.id}
                    className="btn btn-primary py-1.5 text-xs"
                  >
                    <ZapIcon />
                    Execute approved action
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
};

const ZapIcon: React.FC = () => <Sparkles className="h-3.5 w-3.5" />;

// ─── Settings ──────────────────────────────────────────────────────────────

const SettingsTab: React.FC<{ onNotice: (m: string, t?: any) => void }> = ({ onNotice }) => {
  const { openSettingsDestination } = useAccounting();
  const [config, setConfig] = useState<AiConfig | null>(null);
  const [budget, setBudget] = useState<AiBudget | null>(null);
  const [logs, setLogs] = useState<any[]>([]);

  const load = useCallback(async () => {
    try {
      const [cfg, bud, audit] = await Promise.all([
        aiApi.config(),
        aiApi.budget(),
        aiApi.audit(25),
      ]);
      setConfig(cfg.config ?? null);
      setBudget(bud.budget ?? null);
      setLogs(audit.logs || []);
    } catch (err: any) {
      onNotice(err?.message || 'Failed to load AI status', 'error');
    }
  }, [onNotice]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/80 px-4 py-3 dark:border-white/10 dark:bg-white/[0.03]">
        <div className="text-xs text-slate-600 dark:text-slate-300">
          All AI provider credentials, token/cost caps, OCR thresholds, and memory/retention policies are managed centrally in{' '}
          <span className="font-semibold text-slate-900 dark:text-white">
            Master Settings Centre (08 · AI &amp; Intelligence)
          </span>
          .
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            size="sm"
            onClick={() => openSettingsDestination('ai_providers_models')}
            icon={<Settings className="h-3.5 w-3.5" />}
          >
            Providers &amp; Keys (#25)
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openSettingsDestination('ai_budgets_permissions')}
            icon={<Wallet className="h-3.5 w-3.5" />}
          >
            Budgets &amp; Guardrails (#26)
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openSettingsDestination('ocr_document_intelligence')}
            icon={<Receipt className="h-3.5 w-3.5" />}
          >
            OCR &amp; Docs (#27)
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openSettingsDestination('ai_memory_automation')}
            icon={<Cpu className="h-3.5 w-3.5" />}
          >
            Memory &amp; Retention (#28)
          </Button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <StatCard
          label="Primary Provider"
          value={config?.provider || 'Not set'}
          hint={
            config?.modelName
              ? `${config.modelName}${config.fallbackProvider ? ` · Fallback: ${config.fallbackProvider}` : ''}`
              : 'Configure in Master Settings (#25)'
          }
          icon={<Cpu className="h-4 w-4" />}
          tone="blue"
        />
        <StatCard
          label="API Credentials"
          value={config?.hasApiKey ? 'Configured' : 'Missing'}
          hint={`Encrypted AES-256-GCM at rest${config?.hasFallbackApiKey ? ' · Fallback key set' : ''}`}
          icon={<KeyRound className="h-4 w-4" />}
          tone={config?.hasApiKey ? 'emerald' : 'rose'}
        />
        <StatCard
          label="Monthly Token Limit"
          value={budget ? budget.monthlyTokenLimit.toLocaleString() : '—'}
          hint={budget ? `Cost cap ${budget.monthlyCostLimit} · Fail-closed` : 'Configure in Master Settings (#26)'}
          icon={<Wallet className="h-4 w-4" />}
          tone="amber"
        />
      </div>

      <Panel
        title="AI audit trail"
        description="Every configuration change, chat and executed action is logged."
        icon={<ShieldAlert className="h-4 w-4 text-slate-500" />}
      >
        {logs.length === 0 ? (
          <p className="py-4 text-center text-xs text-slate-500">No AI audit entries yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Action</th>
                  <th>Query</th>
                  <th>Summary</th>
                </tr>
              </thead>
              <tbody>
                {logs.map(l => (
                  <tr key={l.id}>
                    <td className="whitespace-nowrap text-xs text-slate-500">
                      {new Date(l.createdAt).toLocaleString()}
                    </td>
                    <td>
                      <StatusBadge tone="info">{l.action}</StatusBadge>
                    </td>
                    <td className="max-w-[280px] truncate text-xs">{l.query}</td>
                    <td className="max-w-[280px] truncate text-xs text-slate-500">
                      {l.responseSummary || '—'}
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