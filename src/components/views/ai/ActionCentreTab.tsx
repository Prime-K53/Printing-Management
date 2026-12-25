import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  History,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Settings2,
  Shield,
  ShieldAlert,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import {
  enterpriseIntelligenceApi,
  type ActionCentreAction,
  type ActionCentreResponse,
  type AssigneeOption,
  type AuthorityPolicyResponse,
  type EnterpriseFinding,
  type FindingDetailResponse,
  type FindingStatus,
  type MonitoringConfig,
} from '../../../services/enterpriseIntelligenceApi';
import { aiApi } from '../../../services/v2Api';
import { Button, InlineAlert, Panel, StatusBadge } from '../../common/ui';

function priorityTone(p: string): 'danger' | 'warning' | 'info' | 'neutral' {
  if (p === 'p1_critical') return 'danger';
  if (p === 'p2_high') return 'warning';
  if (p === 'p3_medium') return 'info';
  return 'neutral';
}

function statusTone(s: string): 'danger' | 'warning' | 'info' | 'success' | 'neutral' {
  if (s === 'open') return 'danger';
  if (s === 'acknowledged') return 'warning';
  if (s === 'investigating') return 'info';
  if (s === 'resolved' || s === 'executed') return 'success';
  return 'neutral';
}

function formatEvidence(evidence: unknown): string {
  if (evidence == null) return '';
  if (typeof evidence === 'string') return evidence;
  try {
    return JSON.stringify(evidence, null, 2);
  } catch {
    return String(evidence);
  }
}

interface ActionCentreTabProps {
  onNotice: (msg: string, tone?: any) => void;
  onNavigate?: (viewId: string) => void;
  initialHub?: string;
}

export const ActionCentreTab: React.FC<ActionCentreTabProps> = ({
  onNotice,
  onNavigate,
  initialHub,
}) => {
  const [data, setData] = useState<ActionCentreResponse | null>(null);
  const [assignees, setAssignees] = useState<AssigneeOption[]>([]);
  const [policy, setPolicy] = useState<AuthorityPolicyResponse | null>(null);
  const [monitoringConfig, setMonitoringConfig] = useState<MonitoringConfig | null>(null);
  const [configDraft, setConfigDraft] = useState<Partial<MonitoringConfig>>({});
  const [showControls, setShowControls] = useState(false);

  const [hub, setHub] = useState<string>(initialHub || 'all');
  const [priority, setPriority] = useState<string>('all');
  const [status, setStatus] = useState<string>('active');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('all');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [search, setSearch] = useState<string>('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [busyActionId, setBusyActionId] = useState<number | null>(null);

  // Selected Finding Detail
  const [selectedFindingId, setSelectedFindingId] = useState<number | null>(null);
  const [detail, setDetail] = useState<FindingDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [noteInput, setNoteInput] = useState('');
  const [dismissReason, setDismissReason] = useState('');
  const [prepareType, setPrepareType] = useState('create_customer_reminder');
  const [prepareDescription, setPrepareDescription] = useState('');
  const [updatingFinding, setUpdatingFinding] = useState(false);

  useEffect(() => {
    if (initialHub) setHub(initialHub);
  }, [initialHub]);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await enterpriseIntelligenceApi.actionCentre({
        hub,
        priority,
        status,
        assignedToUserId: assigneeFilter !== 'all' ? Number(assigneeFilter) : undefined,
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
        search: search.trim() || undefined,
      });
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Unable to load Enterprise Action Centre.');
    } finally {
      setLoading(false);
    }
  }, [hub, priority, status, assigneeFilter, fromDate, toDate, search]);

  const loadMeta = useCallback(async () => {
    try {
      const [aRes, pRes, cRes] = await Promise.all([
        enterpriseIntelligenceApi.assignees(),
        enterpriseIntelligenceApi.authorityPolicy(),
        enterpriseIntelligenceApi.monitoringConfig(),
      ]);
      setAssignees(aRes.assignees);
      setPolicy(pRes);
      setMonitoringConfig(cRes.config);
      setConfigDraft(cRes.config);
    } catch {
      // Non-fatal metadata load
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  const openFinding = async (id: number) => {
    setSelectedFindingId(id);
    setDetailLoading(true);
    setNoteInput('');
    setDismissReason('');
    setPrepareDescription('');
    try {
      const res = await enterpriseIntelligenceApi.findingDetail(id);
      setDetail(res);
      setPrepareType(
        res.finding.findingCategory === 'inventory' || res.finding.findingCategory === 'purchasing'
          ? 'create_purchase_requisition_draft'
          : 'create_customer_reminder'
      );
    } catch (err: any) {
      onNotice(err?.message || 'Unable to load finding details.', 'error');
      setSelectedFindingId(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleLifecycle = async (newStatus?: FindingStatus, assignId?: number | null) => {
    if (!detail) return;
    if (newStatus === 'dismissed' && !dismissReason.trim()) {
      onNotice('Please enter a dismissal reason before dismissing a finding.', 'warning');
      return;
    }
    setUpdatingFinding(true);
    try {
      await enterpriseIntelligenceApi.updateFinding(detail.finding.id, {
        status: newStatus,
        assignedToUserId: assignId,
        note: noteInput.trim() || undefined,
        dismissalReason: newStatus === 'dismissed' ? dismissReason.trim() : undefined,
        resolutionNote: newStatus === 'resolved' ? noteInput.trim() || 'Resolved via Action Centre' : undefined,
      });
      onNotice('Finding updated.', 'success');
      setNoteInput('');
      setDismissReason('');
      await Promise.all([openFinding(detail.finding.id), loadList()]);
    } catch (err: any) {
      onNotice(err?.message || 'Unable to update finding.', 'error');
    } finally {
      setUpdatingFinding(false);
    }
  };

  const handlePrepareAction = async () => {
    if (!detail) return;
    setUpdatingFinding(true);
    try {
      const res = await enterpriseIntelligenceApi.prepareAction(detail.finding.id, {
        actionType: prepareType,
        description: prepareDescription.trim() || `Prepared from finding #${detail.finding.id}: ${detail.finding.description.slice(0, 120)}`,
        parameters:
          prepareType === 'create_purchase_requisition_draft'
            ? {
                demandSource: 'reorder_level',
                notes: `Prepared from finding #${detail.finding.id}`,
                items: [{ description: detail.finding.description.slice(0, 120), quantity: 1, unitCost: 0 }],
              }
            : {
                category: 'follow_up',
                title: detail.finding.description.slice(0, 140),
                description: detail.finding.recommendedAction || detail.finding.description,
              },
      });
      onNotice(
        res.idempotentReplay ? 'Existing prepared action reused (idempotent).' : 'Draft action created and queued for human approval.',
        'success'
      );
      setPrepareDescription('');
      await Promise.all([openFinding(detail.finding.id), loadList()]);
    } catch (err: any) {
      onNotice(err?.message || 'Unable to prepare action.', 'error');
    } finally {
      setUpdatingFinding(false);
    }
  };

  const handleActionDecision = async (action: ActionCentreAction, nextStatus: 'approved' | 'rejected') => {
    setBusyActionId(action.id);
    try {
      await aiApi.setActionStatus(action.id, nextStatus);
      onNotice(`Action #${action.id} marked ${nextStatus}.`, 'success');
      await loadList();
    } catch (err: any) {
      onNotice(err?.message || 'Failed to update action status.', 'error');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleActionExecute = async (action: ActionCentreAction) => {
    setBusyActionId(action.id);
    try {
      await aiApi.executeAction(action.id);
      onNotice(`Action #${action.id} executed successfully.`, 'success');
      await loadList();
    } catch (err: any) {
      onNotice(err?.message || 'Execution blocked or failed.', 'error');
      await loadList();
    } finally {
      setBusyActionId(null);
    }
  };

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    try {
      const res = await enterpriseIntelligenceApi.updateMonitoringConfig(configDraft);
      setMonitoringConfig(res.config);
      setConfigDraft(res.config);
      onNotice('Enterprise monitoring controls updated.', 'success');
    } catch (err: any) {
      onNotice(err?.message || 'Failed to save monitoring config (requires ai:admin).', 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const counts = data?.counts;
  const prepareOptions =
    policy?.policies.filter((p) => p.maxAuthorityLevel === 'prepare' || p.maxAuthorityLevel === 'execute') ?? [];

  return (
    <div className="space-y-4">
      {/* Counters */}
      {counts && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7 text-xs">
          {[
            { label: 'Critical', val: counts.critical, cls: counts.critical > 0 ? 'text-rose-600' : '' },
            { label: 'High Priority', val: counts.high, cls: counts.high > 0 ? 'text-amber-600' : '' },
            { label: 'Open', val: counts.open, cls: '' },
            { label: 'Investigating', val: counts.investigating, cls: '' },
            { label: 'Awaiting Approval', val: counts.awaitingApproval, cls: counts.awaitingApproval > 0 ? 'text-amber-600' : '' },
            { label: 'Executed', val: counts.executed, cls: 'text-emerald-600' },
            { label: 'Failed', val: counts.failed, cls: counts.failed > 0 ? 'text-rose-600' : '' },
          ].map((c) => (
            <div key={c.label} className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-3 py-2">
              <div className="text-[10px] uppercase tracking-wide text-[var(--color-text-muted)]">{c.label}</div>
              <div className={`mt-0.5 text-lg font-semibold ${c.cls}`}>{c.val}</div>
            </div>
          ))}
        </div>
      )}

      {/* Filter Bar */}
      <Panel
        title="Enterprise AI Action Centre"
        description="Filter, investigate, assign, dismiss with reason, resolve, and prepare human-approved ERP actions."
        icon={<ShieldAlert className="h-4 w-4" />}
        actions={
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setShowControls((s) => !s)}
              icon={<Settings2 className="h-3.5 w-3.5" />}
            >
              Monitoring &amp; Policy
            </Button>
            <Button size="sm" variant="secondary" onClick={loadList} icon={<RefreshCw className="h-3.5 w-3.5" />}>
              Refresh
            </Button>
          </div>
        }
      >
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-6 mb-4">
          <div className="relative lg:col-span-2">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--color-text-muted)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search findings or modules..."
              className="w-full rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] py-1.5 pl-8 pr-2.5 text-xs"
            />
          </div>
          <select value={hub} onChange={(e) => setHub(e.target.value)} className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2.5 py-1.5 text-xs">
            <option value="all">All Business Hubs</option>
            <option value="finance">Finance</option>
            <option value="inventory">Inventory</option>
            <option value="production">Production</option>
            <option value="purchasing">Purchasing</option>
            <option value="commercial">Commercial</option>
            <option value="communications">Communications</option>
            <option value="people">People</option>
            <option value="system">System</option>
          </select>
          <select value={priority} onChange={(e) => setPriority(e.target.value)} className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2.5 py-1.5 text-xs">
            <option value="all">All Priorities</option>
            <option value="p1_critical">P1 Critical</option>
            <option value="p2_high">P2 High</option>
            <option value="p3_medium">P3 Medium</option>
            <option value="p4_low">P4 Low</option>
          </select>
          <select value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2.5 py-1.5 text-xs">
            <option value="active">Active (Open/Ack/Inv)</option>
            <option value="all">All Statuses</option>
            <option value="open">Open</option>
            <option value="acknowledged">Acknowledged</option>
            <option value="investigating">Investigating</option>
            <option value="resolved">Resolved</option>
            <option value="dismissed">Dismissed</option>
          </select>
          <select value={assigneeFilter} onChange={(e) => setAssigneeFilter(e.target.value)} className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2.5 py-1.5 text-xs">
            <option value="all">All Assignees</option>
            {assignees.map((u) => (
              <option key={u.id} value={String(u.id)}>
                {u.displayName} ({u.role})
              </option>
            ))}
          </select>
        </div>
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
          <label className="flex items-center gap-1.5 text-[var(--color-text-muted)]">
            From:
            <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2 py-1 text-xs" />
          </label>
          <label className="flex items-center gap-1.5 text-[var(--color-text-muted)]">
            To:
            <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2 py-1 text-xs" />
          </label>
          {(fromDate || toDate || search || hub !== 'all' || priority !== 'all' || assigneeFilter !== 'all') && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setHub('all');
                setPriority('all');
                setStatus('active');
                setAssigneeFilter('all');
                setFromDate('');
                setToDate('');
                setSearch('');
              }}
            >
              Clear Filters
            </Button>
          )}
        </div>

        {error && <InlineAlert tone="error">{error}</InlineAlert>}

        {loading && !data ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--color-text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading findings...
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* Findings List */}
            <div className={`overflow-x-auto ${selectedFindingId ? 'lg:col-span-2' : 'lg:col-span-3'}`}>
              {data && data.findings.length > 0 ? (
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--color-border-subtle)] text-[11px] text-[var(--color-text-muted)]">
                    <tr>
                      <th className="py-2 pr-2 font-medium">Priority</th>
                      <th className="py-2 pr-2 font-medium">Hub</th>
                      <th className="py-2 pr-2 font-medium">Finding</th>
                      <th className="py-2 pr-2 font-medium">Status</th>
                      <th className="py-2 pr-2 font-medium">Assignee</th>
                      <th className="py-2 pr-2 font-medium">Seen</th>
                      <th className="py-2 font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border-subtle)]">
                    {data.findings.map((f: EnterpriseFinding) => (
                      <tr
                        key={f.id}
                        className={`cursor-pointer transition hover:bg-[var(--color-surface-hover)] ${selectedFindingId === f.id ? 'bg-[var(--color-surface-hover)]' : ''}`}
                        onClick={() => openFinding(f.id)}
                      >
                        <td className="py-2 pr-2 whitespace-nowrap">
                          <StatusBadge tone={priorityTone(f.priority)}>{f.priority.replace('_', ' ')}</StatusBadge>
                        </td>
                        <td className="py-2 pr-2 capitalize whitespace-nowrap">{f.findingCategory}</td>
                        <td className="py-2 pr-2">
                          <div className="font-medium text-[var(--color-text-primary)]">{f.description}</div>
                          <div className="text-[11px] text-[var(--color-text-muted)]">
                            {f.sourceModule || f.anomalyType} &middot; {f.authorityLevel}
                            {f.confidencePct != null ? ` · ${f.confidencePct}% conf` : ''}
                          </div>
                        </td>
                        <td className="py-2 pr-2 whitespace-nowrap">
                          <StatusBadge tone={statusTone(f.status)}>{f.status}</StatusBadge>
                        </td>
                        <td className="py-2 pr-2 whitespace-nowrap text-[11px]">{f.assignedToName || 'Unassigned'}</td>
                        <td className="py-2 pr-2 whitespace-nowrap text-[11px] text-[var(--color-text-muted)]">
                          {f.occurrenceCount > 1 ? `${f.occurrenceCount}× · ` : ''}
                          {new Date(f.lastSeenAt).toLocaleDateString()}
                        </td>
                        <td className="py-2 whitespace-nowrap">
                          <Button size="sm" variant="secondary" onClick={(e) => { e.stopPropagation(); openFinding(f.id); }}>
                            Inspect
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="py-10 text-center text-xs text-[var(--color-text-muted)]">
                  No findings match your current filters.
                </div>
              )}
            </div>

            {/* Detail Drawer */}
            {selectedFindingId && (
              <div className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] p-3.5 text-xs space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-medium uppercase text-[var(--color-text-muted)]">Finding #{selectedFindingId}</div>
                    <h4 className="font-semibold text-[var(--color-text-primary)]">{detail?.finding.description || 'Loading...'}</h4>
                  </div>
                  <button type="button" onClick={() => { setSelectedFindingId(null); setDetail(null); }} className="p-1 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]">
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {detailLoading || !detail ? (
                  <div className="flex items-center gap-2 py-6 text-[var(--color-text-muted)]">
                    <Loader2 className="h-4 w-4 animate-spin" /> Loading details...
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-1.5">
                      <StatusBadge tone={priorityTone(detail.finding.priority)}>{detail.finding.priority}</StatusBadge>
                      <StatusBadge tone={statusTone(detail.finding.status)}>{detail.finding.status}</StatusBadge>
                      <StatusBadge tone="info">{detail.finding.authorityLevel}</StatusBadge>
                      <StatusBadge tone="neutral">{detail.finding.dataCompleteness}</StatusBadge>
                    </div>

                    {detail.finding.impactSummary && (
                      <div>
                        <div className="font-medium text-[var(--color-text-primary)]">Impact</div>
                        <p className="text-[var(--color-text-muted)]">{detail.finding.impactSummary}</p>
                      </div>
                    )}
                    {detail.finding.recommendedAction && (
                      <div>
                        <div className="font-medium text-[var(--color-text-primary)]">Recommended Action</div>
                        <p className="text-[var(--color-text-muted)]">{detail.finding.recommendedAction}</p>
                      </div>
                    )}

                    {detail.finding.sourceRefs.length > 0 && (
                      <div>
                        <div className="mb-1 font-medium text-[var(--color-text-primary)]">Linked ERP Records</div>
                        <div className="flex flex-wrap gap-1.5">
                          {detail.finding.sourceRefs.map((ref, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => ref.routeViewId && onNavigate?.(ref.routeViewId)}
                              className="inline-flex items-center gap-1 rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-2 py-0.5 text-[11px] hover:border-[var(--color-accent)]"
                            >
                              {ref.label}
                              {ref.routeViewId && <ExternalLink className="h-3 w-3" />}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {detail.finding.evidence != null && (
                      <details className="rounded border border-[var(--color-border-subtle)] p-2">
                        <summary className="cursor-pointer font-medium">Evidence Payload</summary>
                        <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap text-[10px] text-[var(--color-text-muted)]">
                          {formatEvidence(detail.finding.evidence)}
                        </pre>
                      </details>
                    )}

                    {/* Assignee */}
                    <div className="space-y-1">
                      <label className="flex items-center gap-1 font-medium">
                        <UserCheck className="h-3.5 w-3.5" /> Assign Responsible User
                      </label>
                      <select
                        value={detail.finding.assignedToUserId ?? ''}
                        onChange={(e) => handleLifecycle(undefined, e.target.value ? Number(e.target.value) : null)}
                        disabled={updatingFinding}
                        className="w-full rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-2 py-1 text-xs"
                      >
                        <option value="">Unassigned</option>
                        {assignees.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.displayName} ({u.role})
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Lifecycle Controls */}
                    <div className="space-y-2 border-t border-[var(--color-border-subtle)] pt-2.5">
                      <textarea
                        rows={2}
                        value={noteInput}
                        onChange={(e) => setNoteInput(e.target.value)}
                        placeholder="Add investigation or resolution note..."
                        className="w-full rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-2 text-xs"
                      />
                      <div className="flex flex-wrap gap-1.5">
                        <Button size="sm" variant="secondary" disabled={updatingFinding} onClick={() => handleLifecycle('acknowledged')}>
                          Acknowledge
                        </Button>
                        <Button size="sm" variant="secondary" disabled={updatingFinding} onClick={() => handleLifecycle('investigating')}>
                          Investigate
                        </Button>
                        <Button size="sm" variant="primary" disabled={updatingFinding} onClick={() => handleLifecycle('resolved')}>
                          Resolve
                        </Button>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={dismissReason}
                          onChange={(e) => setDismissReason(e.target.value)}
                          placeholder="Reason required to dismiss..."
                          className="flex-1 rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-2 py-1 text-xs"
                        />
                        <Button size="sm" variant="secondary" disabled={updatingFinding} onClick={() => handleLifecycle('dismissed')}>
                          Dismiss
                        </Button>
                      </div>
                    </div>

                    {/* Prepare Action */}
                    <div className="space-y-2 border-t border-[var(--color-border-subtle)] pt-2.5">
                      <div className="font-medium text-[var(--color-text-primary)]">Prepare Controlled Action</div>
                      <select
                        value={prepareType}
                        onChange={(e) => setPrepareType(e.target.value)}
                        className="w-full rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-2 py-1 text-xs"
                      >
                        {prepareOptions.length > 0 ? (
                          prepareOptions.map((p) => (
                            <option key={p.actionType} value={p.actionType}>
                              {p.label} ({p.maxAuthorityLevel})
                            </option>
                          ))
                        ) : (
                          <>
                            <option value="create_customer_reminder">Prepare Customer Follow-up Reminder</option>
                            <option value="create_purchase_requisition_draft">Prepare Draft Purchase Requisition</option>
                          </>
                        )}
                      </select>
                      <input
                        type="text"
                        value={prepareDescription}
                        onChange={(e) => setPrepareDescription(e.target.value)}
                        placeholder="Optional action summary..."
                        className="w-full rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] px-2 py-1 text-xs"
                      />
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={updatingFinding || monitoringConfig?.defaultAuthorityMode === 'observe'}
                        onClick={handlePrepareAction}
                      >
                        Prepare Draft for Human Approval
                      </Button>
                      {monitoringConfig?.defaultAuthorityMode === 'observe' && (
                        <p className="text-[11px] text-amber-600">Action preparation is disabled while company authority mode is Observe Only.</p>
                      )}
                    </div>

                    {/* History Timeline */}
                    <div className="space-y-1.5 border-t border-[var(--color-border-subtle)] pt-2.5">
                      <div className="flex items-center gap-1 font-medium text-[var(--color-text-primary)]">
                        <History className="h-3.5 w-3.5" /> Lifecycle History ({detail.history.length})
                      </div>
                      <ul className="max-h-40 space-y-1.5 overflow-y-auto text-[11px]">
                        {detail.history.map((h) => (
                          <li key={h.id} className="rounded border border-[var(--color-border-subtle)] px-2 py-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium">{h.eventType}</span>
                              <span className="text-[10px] text-[var(--color-text-muted)]">{new Date(h.createdAt).toLocaleString()}</span>
                            </div>
                            <div className="text-[var(--color-text-muted)]">
                              {h.actorName}
                              {h.fromStatus && h.toStatus ? ` · ${h.fromStatus} → ${h.toStatus}` : ''}
                              {h.assignedToName ? ` · Assigned to ${h.assignedToName}` : ''}
                            </div>
                            {h.note && <div className="mt-0.5 text-[var(--color-text-primary)]">{h.note}</div>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </Panel>

      {/* Monitoring Config & Kill Switch + Authority Policy */}
      {showControls && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Panel
            title="Monitoring Controls & Kill Switch"
            description="Requires ai:admin permission to update thresholds or pause monitoring."
            icon={<Settings2 className="h-4 w-4" />}
          >
            <div className="space-y-3 text-xs">
              <label className="flex items-center justify-between rounded border border-[var(--color-border-subtle)] p-2.5">
                <div>
                  <div className="font-medium">Proactive Monitoring Enabled</div>
                  <div className="text-[11px] text-[var(--color-text-muted)]">Master kill switch for scheduled &amp; standard manual sweeps.</div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(configDraft.enabled)}
                  onChange={(e) => setConfigDraft((d) => ({ ...d, enabled: e.target.checked }))}
                  className="h-4 w-4"
                />
              </label>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--color-text-muted)]">Default Authority Mode</span>
                  <select
                    value={configDraft.defaultAuthorityMode || 'recommend'}
                    onChange={(e) => setConfigDraft((d) => ({ ...d, defaultAuthorityMode: e.target.value as any }))}
                    className="w-full rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2 py-1"
                  >
                    <option value="observe">Observe Only (no prep)</option>
                    <option value="recommend">Recommend</option>
                    <option value="prepare">Prepare Drafts</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--color-text-muted)]">Frequency</span>
                  <select
                    value={configDraft.monitoringFrequency || 'daily'}
                    onChange={(e) => setConfigDraft((d) => ({ ...d, monitoringFrequency: e.target.value as any }))}
                    className="w-full rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2 py-1"
                  >
                    <option value="hourly">Hourly</option>
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                    <option value="manual">Manual Only</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--color-text-muted)]">Cost Overrun %</span>
                  <input
                    type="number"
                    value={configDraft.costOverrunPctThreshold ?? 15}
                    onChange={(e) => setConfigDraft((d) => ({ ...d, costOverrunPctThreshold: Number(e.target.value) }))}
                    className="w-full rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2 py-1"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--color-text-muted)]">Shortage Horizon (days)</span>
                  <input
                    type="number"
                    value={configDraft.shortageHorizonDays ?? 30}
                    onChange={(e) => setConfigDraft((d) => ({ ...d, shortageHorizonDays: Number(e.target.value) }))}
                    className="w-full rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2 py-1"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--color-text-muted)]">Waste % Threshold</span>
                  <input
                    type="number"
                    value={configDraft.wastePctThreshold ?? 10}
                    onChange={(e) => setConfigDraft((d) => ({ ...d, wastePctThreshold: Number(e.target.value) }))}
                    className="w-full rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2 py-1"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--color-text-muted)]">Supplier Price Increase %</span>
                  <input
                    type="number"
                    value={configDraft.priceIncreasePctThreshold ?? 10}
                    onChange={(e) => setConfigDraft((d) => ({ ...d, priceIncreasePctThreshold: Number(e.target.value) }))}
                    className="w-full rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2 py-1"
                  />
                </label>
              </div>

              <div className="flex justify-end">
                <Button size="sm" variant="primary" disabled={savingConfig} onClick={handleSaveConfig}>
                  {savingConfig ? 'Saving...' : 'Save Monitoring Settings'}
                </Button>
              </div>
            </div>
          </Panel>

          <Panel
            title="4-Level AI Authority Policy"
            description="High-impact ERP changes always require manual ERP approval workflows."
            icon={<Shield className="h-4 w-4" />}
          >
            {policy ? (
              <div className="space-y-2.5 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  {policy.levels.map((l) => (
                    <div key={l.level} className="rounded border border-[var(--color-border-subtle)] p-2">
                      <div className="font-semibold uppercase text-[10px] text-[var(--color-text-primary)]">{l.level}</div>
                      <div className="text-[11px] text-[var(--color-text-muted)]">{l.description}</div>
                    </div>
                  ))}
                </div>
                <div className="max-h-48 overflow-y-auto">
                  <table className="w-full text-left text-[11px]">
                    <thead className="border-b border-[var(--color-border-subtle)] text-[var(--color-text-muted)]">
                      <tr>
                        <th className="py-1 pr-2 font-medium">Action</th>
                        <th className="py-1 pr-2 font-medium">Max Level</th>
                        <th className="py-1 font-medium">Approval</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--color-border-subtle)]">
                      {policy.policies.map((p) => (
                        <tr key={p.actionType}>
                          <td className="py-1 pr-2">{p.label}</td>
                          <td className="py-1 pr-2 uppercase text-[10px]">{p.maxAuthorityLevel}</td>
                          <td className="py-1">{p.requiresHumanApproval ? 'Human Required' : 'Auto'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <p className="text-xs text-[var(--color-text-muted)]">Loading authority policy...</p>
            )}
          </Panel>
        </div>
      )}

      {/* Controlled Actions Approval & Execution Queues */}
      {data && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Panel
            title={`Approvals & Ready Queue (${data.actions.awaitingApproval.length + data.actions.approvedReady.length})`}
            description="Maker-checker queue: approve drafts first, then execute explicitly."
            icon={<CheckCircle2 className="h-4 w-4" />}
          >
            {data.actions.awaitingApproval.length === 0 && data.actions.approvedReady.length === 0 ? (
              <p className="text-xs text-[var(--color-text-muted)]">No proposed actions awaiting approval or execution.</p>
            ) : (
              <ul className="divide-y divide-[var(--color-border-subtle)] text-xs">
                {[...data.actions.awaitingApproval, ...data.actions.approvedReady].map((a) => (
                  <li key={a.id} className="space-y-2 py-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-medium text-[var(--color-text-primary)]">{a.description}</div>
                        <div className="text-[11px] text-[var(--color-text-muted)]">
                          #{a.id} &middot; {a.actionType} &middot; {a.authorityLevel}
                          {a.sourceFindingId ? ` · Finding #${a.sourceFindingId}` : ''}
                        </div>
                      </div>
                      <StatusBadge tone={a.status === 'approved' ? 'info' : 'warning'}>{a.status}</StatusBadge>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {a.status === 'pending' && (
                        <>
                          <Button size="sm" variant="primary" disabled={busyActionId === a.id} onClick={() => handleActionDecision(a, 'approved')}>
                            Approve
                          </Button>
                          <Button size="sm" variant="secondary" disabled={busyActionId === a.id} onClick={() => handleActionDecision(a, 'rejected')}>
                            Reject
                          </Button>
                        </>
                      )}
                      {a.status === 'approved' && (
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busyActionId === a.id}
                          onClick={() => handleActionExecute(a)}
                          icon={<Play className="h-3 w-3" />}
                        >
                          Execute Safely
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel
            title={`Executed & Failed Actions (${data.actions.executed.length + data.actions.failed.length})`}
            description="Complete audit outcome of prepared ERP actions."
            icon={<XCircle className="h-4 w-4" />}
          >
            {data.actions.executed.length === 0 && data.actions.failed.length === 0 ? (
              <p className="text-xs text-[var(--color-text-muted)]">No executed or failed actions recorded yet.</p>
            ) : (
              <ul className="divide-y divide-[var(--color-border-subtle)] text-xs">
                {[...data.actions.failed, ...data.actions.executed].slice(0, 20).map((a) => (
                  <li key={a.id} className="flex items-start justify-between gap-2 py-2">
                    <div>
                      <div className="font-medium text-[var(--color-text-primary)]">{a.description}</div>
                      <div className="text-[11px] text-[var(--color-text-muted)]">
                        #{a.id} &middot; {a.actionType} &middot; {new Date(a.executedAt || a.updatedAt).toLocaleString()}
                      </div>
                      {a.lastError && <div className="mt-0.5 text-[11px] text-rose-600">{a.lastError}</div>}
                    </div>
                    <StatusBadge tone={a.status === 'executed' ? 'success' : 'danger'}>{a.status}</StatusBadge>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
};
