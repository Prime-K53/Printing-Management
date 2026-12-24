import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Archive,
  CheckCircle2,
  ClipboardCheck,
  Database,
  Download,
  ExternalLink,
  HardDrive,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
  XCircle,
} from 'lucide-react';
import { useAccounting } from '../../../context/AccountingContext';
import { useAuth } from '../../../context/AuthContext';
import { appDialog } from '../../../design-system';
import { requestJsonRaw } from '../../../services/http';
import {
  ApprovalPolicy,
  ApprovalRequest,
  financeControlsApi,
} from '../../../services/financeControlsApi';
import { settingsApi } from '../../../services/settingsApi';
import {
  COMPLIANCE_SPEC_VERSION,
  validateComplianceConfig,
} from '../../../shared/complianceValidation';
import { SETTINGS_CATEGORIES } from '../../../shared/settingsSchema';
import { adminApi, aiApi, AuditSummary } from '../../../services/v2Api';
import { HealthDashboard } from '../../admin/HealthDashboard';
import { ReleaseManager } from '../../admin/ReleaseManager';
import { TwoFactorSetup } from '../../auth/TwoFactorSetup';
import { Button, InlineAlert, StatusBadge } from '../../common/ui';
import {
  FieldRow,
  SectionCard,
  SectionSaveBar,
  SettingsPanelProps,
  ToggleRow,
} from './SettingsSectionShell';

interface MemberRow {
  membershipId: number;
  userId: number;
  username: string;
  email: string;
  displayName: string;
  userActive: boolean;
  role: string;
  membershipActive: boolean;
  expiresOn: string | null;
  lastLoginAt: string | null;
}

interface InvitationRow {
  id: number;
  email: string;
  username: string;
  role: string;
  status: string;
  inviteExpiresAt: string;
}

interface AuditLogEntry {
  id: number;
  occurredAt: string;
  actorUsername: string | null;
  action: string;
  tableName: string;
  recordId: number;
  sha256Hash: string;
}

export const GovernanceAndSystemPanels: React.FC<SettingsPanelProps> = ({
  destinationId,
  payload,
  canEdit,
  savingSection,
  onSaveSection,
}) => {
  const {
    triggerShortcutNotice,
    setCurrentView,
    employees,
    exportDataToJson,
    importDataFromJson,
    resetToDemoData,
    clearAllData,
  } = useAccounting();
  const { activeCompany, hasPermission, user } = useAuth();

  const s = payload.settings;
  const [secForm, setSecForm] = useState(s.security);
  const [privForm, setPrivForm] = useState(s.privacy);
  const [sysForm, setSysForm] = useState(s.systemAdmin);

  useEffect(() => {
    setSecForm(s.security);
    setPrivForm(s.privacy);
    setSysForm(s.systemAdmin);
  }, [s.security, s.privacy, s.systemAdmin]);

  // 29 · Users & Permissions
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [invitations, setInvitations] = useState<InvitationRow[]>([]);
  const [matrixRows, setMatrixRows] = useState<
    Array<{ permission: string; roles: Record<string, boolean> }>
  >([]);
  const [loadingAccess, setLoadingAccess] = useState(false);

  // 30 · Approvals & Workflows
  const [policies, setPolicies] = useState<ApprovalPolicy[]>([]);
  const [policyDrafts, setPolicyDrafts] = useState<
    Record<string, { thresholdAmount: string; isEnabled: boolean }>
  >({});
  const [pendingApprovals, setPendingApprovals] = useState<ApprovalRequest[]>([]);
  const [loadingApprovals, setLoadingApprovals] = useState(false);
  const [savingPolicyKey, setSavingPolicyKey] = useState<string | null>(null);
  const [decidingId, setDecidingId] = useState<number | null>(null);

  // 31 · Audit & Activity Logs
  const [ledgerLogs, setLedgerLogs] = useState<AuditLogEntry[]>([]);
  const [aiLogs, setAiLogs] = useState<any[]>([]);
  const [auditSummary, setAuditSummary] = useState<AuditSummary | null>(null);
  const [auditFilter, setAuditFilter] = useState('');
  const [loadingAudit, setLoadingAudit] = useState(false);

  // 34 · Backup & Recovery
  const [backups, setBackups] = useState<string[]>([]);
  const [backupStatus, setBackupStatus] = useState<any>(null);
  const [restoreReadiness, setRestoreReadiness] = useState<any>(null);
  const [securityOverview, setSecurityOverview] = useState<any>(null);
  const [loadingBackups, setLoadingBackups] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [verifyingFile, setVerifyingFile] = useState<string | null>(null);
  const [testingRestoreFile, setTestingRestoreFile] = useState<string | null>(null);
  const [lastBackupDrill, setLastBackupDrill] = useState<{
    fileName: string;
    kind: 'verify' | 'restore';
    ok: boolean;
    message: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const canManageUsers = hasPermission('users:list');
  const canReadAudit = hasPermission('audit:read');
  const canConfigureApprovals = hasPermission('approvals:configure');
  const canDecideApprovals = hasPermission('approvals:decide');
  const canReadApprovals = hasPermission('approvals:read');
  const canWriteAdmin = hasPermission('admin:write');
  // Maker-checker: the requester cannot approve their own request.
  const isOwnApprovalRequest = (req: ApprovalRequest) => req.requested_by === user?.id;

  const loadUsersAndMatrix = useCallback(async () => {
    setLoadingAccess(true);
    try {
      const mRes = await requestJsonRaw<any>('/api/permissions/matrix');
      if (mRes.ok) {
        setMatrixRows(mRes.data?.matrix || []);
      }
      if (canManageUsers) {
        const uRes = await requestJsonRaw<any>('/api/users');
        if (uRes.ok) {
          setMembers(uRes.data?.members || []);
          setInvitations(uRes.data?.invitations || []);
        }
      }
    } finally {
      setLoadingAccess(false);
    }
  }, [canManageUsers]);

  const loadApprovals = useCallback(async () => {
    if (!canReadApprovals && !canConfigureApprovals) return;
    setLoadingApprovals(true);
    try {
      const [pols, reqs] = await Promise.all([
        financeControlsApi.listPolicies().catch(() => [] as ApprovalPolicy[]),
        financeControlsApi.listApprovals('pending').catch(() => [] as ApprovalRequest[]),
      ]);
      setPolicies(pols);
      const drafts: Record<string, { thresholdAmount: string; isEnabled: boolean }> = {};
      for (const p of pols) {
        drafts[p.action_type] = {
          thresholdAmount: String(p.threshold_amount ?? '0'),
          isEnabled: Boolean(p.is_enabled),
        };
      }
      setPolicyDrafts(drafts);
      setPendingApprovals(reqs);
    } finally {
      setLoadingApprovals(false);
    }
  }, [canReadApprovals, canConfigureApprovals]);

  const loadAudit = useCallback(async () => {
    setLoadingAudit(true);
    try {
      const [ledgerRes, aiRes, summaryRes] = await Promise.all([
        canReadAudit
          ? requestJsonRaw<any>('/api/audit/logs?limit=40')
          : Promise.resolve({ ok: false, data: null }),
        aiApi.audit(30).catch(() => ({ logs: [] })),
        adminApi.auditSummary().catch(() => null),
      ]);
      if (ledgerRes.ok) {
        setLedgerLogs(ledgerRes.data?.logs || []);
      }
      setAiLogs(aiRes.logs || []);
      setAuditSummary(summaryRes);
    } finally {
      setLoadingAudit(false);
    }
  }, [canReadAudit]);

  const loadBackups = useCallback(async () => {
    setLoadingBackups(true);
    try {
      const [list, status, readiness, overview] = await Promise.all([
        settingsApi.listBackups().catch(() => [] as string[]),
        adminApi.backupStatus().catch(() => null),
        adminApi.restoreReadiness().catch(() => null),
        adminApi.securityOverview().catch(() => null),
      ]);
      setBackups(list);
      setBackupStatus(status);
      setRestoreReadiness(readiness);
      setSecurityOverview(overview);
    } finally {
      setLoadingBackups(false);
    }
  }, []);

  useEffect(() => {
    if (destinationId === 'users_permissions') void loadUsersAndMatrix();
    if (destinationId === 'approvals_workflows') void loadApprovals();
    if (destinationId === 'audit_activity_logs') void loadAudit();
    if (destinationId === 'backup_recovery') void loadBackups();
  }, [destinationId, loadUsersAndMatrix, loadApprovals, loadAudit, loadBackups]);

  const dirtySec = JSON.stringify(secForm) !== JSON.stringify(s.security);
  const dirtyPriv = JSON.stringify(privForm) !== JSON.stringify(s.privacy);
  const dirtySys = JSON.stringify(sysForm) !== JSON.stringify(s.systemAdmin);

  const handleSavePolicy = async (actionType: string) => {
    const draft = policyDrafts[actionType];
    if (!draft) return;
    setSavingPolicyKey(actionType);
    try {
      await financeControlsApi.updatePolicy({
        actionType,
        thresholdAmount: String(Number(draft.thresholdAmount || 0)),
        isEnabled: draft.isEnabled,
      });
      triggerShortcutNotice(`Updated approval threshold for ${actionType}`, 'success');
      await loadApprovals();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to update approval policy', 'error');
    } finally {
      setSavingPolicyKey(null);
    }
  };

  const handleDecideApproval = async (id: number, decision: 'approve' | 'reject') => {
    setDecidingId(id);
    try {
      if (decision === 'approve') {
        await financeControlsApi.approve(id, 'Approved from Master Settings Centre');
        triggerShortcutNotice(`Approval request #${id} approved`, 'success');
      } else {
        const note = await appDialog.prompt({
          title: 'Reject Approval Request',
          message: 'Enter a clear reason for rejecting this workflow request.',
          label: 'Rejection Reason',
          required: true,
          destructive: true,
          confirmLabel: 'Reject Request',
        });
        if (!note) {
          setDecidingId(null);
          return;
        }
        await financeControlsApi.reject(id, note);
        triggerShortcutNotice(`Approval request #${id} rejected`, 'info');
      }
      await loadApprovals();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to record decision', 'error');
    } finally {
      setDecidingId(null);
    }
  };

  const handleCreateServerBackup = async () => {
    setCreatingBackup(true);
    try {
      const res = await settingsApi.createBackup(sysForm.backupRetentionCount || 10);
      triggerShortcutNotice(`Server backup created: ${res.fileName}`, 'success');
      await loadBackups();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to create server backup', 'error');
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleDownloadBackup = async (fileName: string) => {
    try {
      await settingsApi.downloadBackup(fileName);
      triggerShortcutNotice(`Downloading ${fileName}`, 'success');
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Download failed', 'error');
    }
  };

  const handleVerifyBackup = async (fileName: string) => {
    setVerifyingFile(fileName);
    try {
      const res = await settingsApi.verifyBackup(fileName);
      setLastBackupDrill({
        fileName,
        kind: 'verify',
        ok: res.ok,
        message: res.ok
          ? `SHA-256 verified (${String(res.actualSha256 || '').slice(0, 12)}…)`
          : res.errors.join('; ') || 'Verification failed',
      });
      triggerShortcutNotice(
        res.ok ? `Backup integrity verified: ${fileName}` : `Verification failed: ${fileName}`,
        res.ok ? 'success' : 'error'
      );
    } catch (err: any) {
      setLastBackupDrill({
        fileName,
        kind: 'verify',
        ok: false,
        message: err?.message || 'Verification request failed',
      });
      triggerShortcutNotice(err?.message || 'Verification failed', 'error');
    } finally {
      setVerifyingFile(null);
    }
  };

  const handleTestRestore = async (fileName: string) => {
    setTestingRestoreFile(fileName);
    try {
      const res = await settingsApi.testRestoreBackup(fileName);
      setLastBackupDrill({
        fileName,
        kind: 'restore',
        ok: res.ok,
        message: res.ok
          ? `Isolated restore passed in ${res.durationMs}ms (migration ${res.schemaMigrationVersion || 'n/a'}, TB diff ${res.trialBalanceDiffUnits}, negative FIFO lots ${res.fifoNegativeLotCount})`
          : res.errors.join('; ') || 'Isolated restore failed',
      });
      triggerShortcutNotice(
        res.ok ? `Isolated restore passed: ${fileName}` : `Isolated restore failed: ${fileName}`,
        res.ok ? 'success' : 'error'
      );
      await loadBackups();
    } catch (err: any) {
      setLastBackupDrill({
        fileName,
        kind: 'restore',
        ok: false,
        message: err?.message || 'Isolated restore failed',
      });
      triggerShortcutNotice(err?.message || 'Isolated restore failed', 'error');
    } finally {
      setTestingRestoreFile(null);
    }
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const confirmed = await appDialog.confirm({
        title: 'Restore Browser Working Copy',
        message:
          'This replaces local browser cache tables with the selected JSON export. Authoritative server PostgreSQL tables are NOT overwritten.',
        confirmLabel: 'Import Working Copy',
        destructive: true,
      });
      if (!confirmed) return;
      const ok = importDataFromJson(text);
      triggerShortcutNotice(
        ok ? 'Browser working copy imported cleanly.' : 'Invalid JSON backup payload.',
        ok ? 'success' : 'error'
      );
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // ── 29 · Users & Permissions ────────────────────────────────────────────────
  if (destinationId === 'users_permissions') {
    return (
      <div className="space-y-5">
        <SectionCard
          title="Users, Roles & Access Matrix"
          subtitle="Company memberships, active user roster, pending invitations, and server-enforced RBAC permission coverage."
          actions={
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                loading={loadingAccess}
                onClick={() => void loadUsersAndMatrix()}
                icon={<RefreshCw className="h-3.5 w-3.5" />}
              >
                Refresh
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => setCurrentView('access-control')}
                icon={<ExternalLink className="h-3.5 w-3.5" />}
              >
                Open Full Access Control
              </Button>
            </div>
          }
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Active Operator
              </div>
              <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                {user?.displayName || user?.username || 'Authenticated User'}
              </div>
              <div className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
                Role: {payload.role || activeCompany?.role || 'Member'}
              </div>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Active Company Members
              </div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {canManageUsers ? members.length : 'Restricted'}
              </div>
              <div className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
                {canManageUsers
                  ? `${invitations.filter(i => i.status === 'pending').length} pending invitation(s)`
                  : 'Requires users:list permission'}
              </div>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                RBAC Permission Rules
              </div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {matrixRows.length}
              </div>
              <div className="mt-0.5 text-2xs text-slate-500 dark:text-slate-400">
                Enforced on every Express route
              </div>
            </div>
          </div>

          {canManageUsers && members.length > 0 && (
            <div className="surface overflow-hidden">
              <div className="overflow-x-auto">
                <table className="data-table data-table-compact">
                  <thead>
                    <tr>
                      <th>User</th>
                      <th>Email</th>
                      <th>Role</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {members.slice(0, 10).map(m => (
                      <tr key={m.membershipId}>
                        <td className="font-semibold text-slate-900 dark:text-slate-100">
                          {m.displayName || m.username}
                        </td>
                        <td className="font-mono text-slate-600 dark:text-slate-300">{m.email}</td>
                        <td>
                          <StatusBadge tone={m.role === 'Administrator' ? 'info' : 'neutral'}>
                            {m.role}
                          </StatusBadge>
                        </td>
                        <td>
                          <StatusBadge tone={m.membershipActive && m.userActive ? 'success' : 'warning'}>
                            {m.membershipActive && m.userActive ? 'Active' : 'Inactive'}
                          </StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {matrixRows.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Permission Matrix Preview (Top 12 Capabilities)
                </span>
                <Users className="h-4 w-4 text-slate-400" />
              </div>
              <div className="surface overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="data-table data-table-compact">
                    <thead>
                      <tr>
                        <th>Permission</th>
                        <th>Admin</th>
                        <th>Accountant</th>
                        <th>Bookkeeper</th>
                        <th>Prod Mgr</th>
                        <th>Read-Only</th>
                      </tr>
                    </thead>
                    <tbody>
                      {matrixRows.slice(0, 12).map(row => (
                        <tr key={row.permission}>
                          <td className="font-mono text-slate-800 dark:text-slate-200">
                            {row.permission}
                          </td>
                          {(['Administrator', 'Accountant', 'Bookkeeper', 'ProductionManager', 'Read-Only'] as const).map(
                            roleKey => (
                              <td key={roleKey}>
                                {row.roles?.[roleKey] ? (
                                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                                ) : (
                                  <span className="text-slate-300 dark:text-slate-600">—</span>
                                )}
                              </td>
                            )
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </SectionCard>
      </div>
    );
  }

  // ── 30 · Approvals & Workflows ──────────────────────────────────────────────
  if (destinationId === 'approvals_workflows') {
    return (
      <div className="space-y-5">
        <SectionCard
          title="Financial Approval Policies & Thresholds"
          subtitle="Dual-control approval triggers enforced server-side before posting high-value refunds, voids, discounts, or write-offs."
          actions={
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                loading={loadingApprovals}
                onClick={() => void loadApprovals()}
                icon={<RefreshCw className="h-3.5 w-3.5" />}
              >
                Refresh
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => setCurrentView('finance-controls')}
                icon={<ExternalLink className="h-3.5 w-3.5" />}
              >
                Open Finance Controls
              </Button>
            </div>
          }
        >
          {policies.length === 0 ? (
            <InlineAlert tone="info">
              No configurable approval threshold policies found or approval read permission is not granted.
            </InlineAlert>
          ) : (
            <div className="space-y-2.5">
              {policies.map(policy => {
                const draft = policyDrafts[policy.action_type] || {
                  thresholdAmount: String(policy.threshold_amount),
                  isEnabled: policy.is_enabled,
                };
                const changed =
                  draft.thresholdAmount !== String(policy.threshold_amount) ||
                  draft.isEnabled !== policy.is_enabled;
                return (
                  <div
                    key={policy.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 dark:border-white/10 dark:bg-white/[0.02]"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {policy.action_type}
                      </div>
                      <div className="text-2xs text-slate-500 dark:text-slate-400">
                        {policy.require_note ? 'Decision note mandatory' : 'Optional decision note'}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="flex items-center gap-1.5 text-2xs text-slate-600 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={draft.isEnabled}
                          disabled={!canConfigureApprovals}
                          onChange={e =>
                            setPolicyDrafts(prev => ({
                              ...prev,
                              [policy.action_type]: { ...draft, isEnabled: e.target.checked },
                            }))
                          }
                        />
                        Enabled
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        disabled={!canConfigureApprovals}
                        value={draft.thresholdAmount}
                        onChange={e =>
                          setPolicyDrafts(prev => ({
                            ...prev,
                            [policy.action_type]: { ...draft, thresholdAmount: e.target.value },
                          }))
                        }
                        className="app-input app-input-mono w-28 py-1 text-xs tabular-nums"
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!canConfigureApprovals || !changed}
                        loading={savingPolicyKey === policy.action_type}
                        onClick={() => void handleSavePolicy(policy.action_type)}
                      >
                        Update
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </SectionCard>

        <SectionCard
          title="Pending Workflow Requests"
          subtitle="Approve or reject queued high-value financial or inventory requests awaiting dual-control authorization."
        >
          {pendingApprovals.length === 0 ? (
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              <span>No pending approval requests in queue.</span>
            </div>
          ) : (
            <div className="surface overflow-hidden">
              <div className="overflow-x-auto">
                <table className="data-table data-table-compact">
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Action</th>
                      <th>Entity</th>
                      <th className="text-right">Amount</th>
                      <th>Requested By</th>
                      <th className="text-right">Decision</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pendingApprovals.map(req => (
                      <tr key={req.id}>
                        <td className="font-mono tabular-nums">#{req.id}</td>
                        <td className="font-mono">{req.action_type}</td>
                        <td>
                          {req.entity_type} {req.entity_id != null ? `#${req.entity_id}` : ''}
                        </td>
                        <td className="text-right font-mono tabular-nums">
                          {s.currencies.currencySymbol}
                          {Number(req.amount || 0).toLocaleString()}
                        </td>
                        <td>{req.requested_by_name || `User #${req.requested_by}`}</td>
                        <td className="text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {isOwnApprovalRequest(req) ? (
                              <span className="text-2xs text-slate-500 dark:text-slate-400">
                                Requested by you — awaiting another approver
                              </span>
                            ) : (
                              <>
                                <Button
                                  variant="emerald"
                                  size="sm"
                                  disabled={!canDecideApprovals}
                                  loading={decidingId === req.id}
                                  onClick={() => void handleDecideApproval(req.id, 'approve')}
                                >
                                  Approve
                                </Button>
                                <Button
                                  variant="danger"
                                  size="sm"
                                  disabled={!canDecideApprovals}
                                  loading={decidingId === req.id}
                                  onClick={() => void handleDecideApproval(req.id, 'reject')}
                                >
                                  Reject
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </SectionCard>
      </div>
    );
  }

  // ── 31 · Audit & Activity Logs ──────────────────────────────────────────────
  if (destinationId === 'audit_activity_logs') {
    const q = auditFilter.trim().toLowerCase();
    const filteredLedger = ledgerLogs.filter(l =>
      !q
        ? true
        : (l.actorUsername || '').toLowerCase().includes(q) ||
          l.action.toLowerCase().includes(q) ||
          l.tableName.toLowerCase().includes(q)
    );

    return (
      <div className="space-y-5">
        <SectionCard
          title="Hash-Chained Ledger & Settings Audit Trail"
          subtitle="Immutable SHA-256 hash-chained audit history covering configuration changes, postings, and security events."
          actions={
            <Button
              variant="secondary"
              size="sm"
              loading={loadingAudit}
              onClick={() => void loadAudit()}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              Refresh Logs
            </Button>
          }
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                24h Total Actions
              </div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {auditSummary?.totalActions ?? ledgerLogs.length}
              </div>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                24h Critical Events
              </div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-amber-600 dark:text-amber-400">
                {auditSummary?.criticalActions ?? 0}
              </div>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                AI Assistant Audit Entries
              </div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {aiLogs.length}
              </div>
            </div>
          </div>

          <FieldRow label="Filter Ledger Logs">
            <input
              type="text"
              value={auditFilter}
              onChange={e => setAuditFilter(e.target.value)}
              placeholder="Filter by actor, action, or table (e.g. company_settings)..."
              className="app-input"
            />
          </FieldRow>

          {!canReadAudit ? (
            <InlineAlert tone="warning">
              Reading the ledger audit log requires the <code>audit:read</code> permission.
            </InlineAlert>
          ) : filteredLedger.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">No matching audit entries.</p>
          ) : (
            <div className="surface overflow-hidden">
              <div className="overflow-x-auto">
                <table className="data-table data-table-compact">
                  <thead>
                    <tr>
                      <th>Timestamp</th>
                      <th>Actor</th>
                      <th>Action</th>
                      <th>Table / Record</th>
                      <th>SHA-256 Digest</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLedger.map(entry => (
                      <tr key={entry.id}>
                        <td className="font-mono whitespace-nowrap">
                          {new Date(entry.occurredAt).toLocaleString()}
                        </td>
                        <td className="font-semibold text-slate-800 dark:text-slate-200">
                          {entry.actorUsername || 'system'}
                        </td>
                        <td>
                          <StatusBadge tone="neutral">{entry.action}</StatusBadge>
                        </td>
                        <td className="font-mono">
                          {entry.tableName} #{entry.recordId}
                        </td>
                        <td className="font-mono text-slate-500 dark:text-slate-400">
                          {entry.sha256Hash ? `${entry.sha256Hash.slice(0, 14)}…` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </SectionCard>
      </div>
    );
  }

  // ── 32 · Security & Data Protection ─────────────────────────────────────────
  if (destinationId === 'security_data_protection') {
    return (
      <div className="space-y-5">
        <SectionCard
          title="Authentication, Password & Session Policy"
          subtitle="Company-wide password complexity, lockout thresholds, idle session lifetime, and cryptographic audit integrity."
          actions={
            <StatusBadge tone={payload.environmentStatus.rlsActive ? 'success' : 'warning'} showIcon>
              {payload.environmentStatus.rlsActive ? 'PostgreSQL RLS Active' : 'RLS Standby'}
            </StatusBadge>
          }
        >
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <FieldRow label="Minimum Password Length">
              <input
                type="number"
                min={8}
                max={64}
                disabled={!canEdit}
                value={secForm.minPasswordLength}
                onChange={e =>
                  setSecForm(f => ({
                    ...f,
                    minPasswordLength: Math.max(8, Number(e.target.value) || 8),
                  }))
                }
                className="app-input app-input-mono tabular-nums"
              />
            </FieldRow>
            <FieldRow label="Idle Session Timeout (minutes)">
              <input
                type="number"
                min={5}
                max={1440}
                disabled={!canEdit}
                value={secForm.sessionTimeoutMinutes}
                onChange={e =>
                  setSecForm(f => ({
                    ...f,
                    sessionTimeoutMinutes: Math.max(5, Number(e.target.value) || 60),
                  }))
                }
                className="app-input app-input-mono tabular-nums"
              />
            </FieldRow>
            <FieldRow label="Max Failed Login Attempts">
              <input
                type="number"
                min={3}
                max={20}
                disabled={!canEdit}
                value={secForm.maxFailedLoginAttempts}
                onChange={e =>
                  setSecForm(f => ({
                    ...f,
                    maxFailedLoginAttempts: Math.max(3, Number(e.target.value) || 5),
                  }))
                }
                className="app-input app-input-mono tabular-nums"
              />
            </FieldRow>
          </div>

          <div className="space-y-2.5">
            <ToggleRow
              label="Require 2FA for Administrator Accounts"
              description="Enforces authenticator TOTP verification for users holding Administrator membership."
              checked={secForm.require2faForAdmins}
              disabled={!canEdit}
              onChange={next => setSecForm(f => ({ ...f, require2faForAdmins: next }))}
            />
            <ToggleRow
              label="Require Password Complexity"
              description="Require uppercase, lowercase, numeric, and symbol character classes on password resets."
              checked={secForm.requirePasswordComplexity}
              disabled={!canEdit}
              onChange={next => setSecForm(f => ({ ...f, requirePasswordComplexity: next }))}
            />
            <ToggleRow
              label="Enable Audit Hash-Chain Verification"
              description="Maintains SHA-256 linked integrity proofs across financial and settings mutations."
              checked={secForm.auditHashVerificationEnabled}
              disabled={!canEdit}
              onChange={next => setSecForm(f => ({ ...f, auditHashVerificationEnabled: next }))}
            />
          </div>

          <SectionSaveBar
            canEdit={canEdit}
            dirty={dirtySec}
            saving={savingSection === 'security'}
            onReset={() => setSecForm(s.security)}
            onSave={() => void onSaveSection('security', secForm)}
          />
        </SectionCard>

        <SectionCard
          title="Personal Two-Factor Authentication (TOTP)"
          subtitle="Manage your own authenticator enrolment and one-time backup recovery codes."
        >
          <TwoFactorSetup />
        </SectionCard>
      </div>
    );
  }

  // ── 33 · Privacy & Compliance ───────────────────────────────────────────────
  if (destinationId === 'privacy_compliance') {
    const complianceReport = validateComplianceConfig({
      settings: {
        ...s,
        privacy: privForm,
      },
      employees,
    });
    const signOffName = user?.displayName || user?.username || 'Authorized Owner';

    return (
      <div className="space-y-5">
        <SectionCard
          title="Statutory & Operational Compliance Checklist"
          subtitle={`Versioned rule spec ${COMPLIANCE_SPEC_VERSION} — validates tax TPIN/GL setup, payroll bank file readiness, 7-year statutory retention, and document identity.`}
          actions={
            <div className="flex items-center gap-2">
              <StatusBadge
                tone={
                  complianceReport.overallStatus === 'ready'
                    ? 'success'
                    : complianceReport.overallStatus === 'warnings'
                    ? 'warning'
                    : 'danger'
                }
              >
                {complianceReport.summary.passed}/{complianceReport.summary.total} passed · {complianceReport.summary.failed} blocked
              </StatusBadge>
              <StatusBadge
                tone={complianceReport.ownerSignOff.status === 'signed_off' ? 'success' : 'warning'}
              >
                {complianceReport.ownerSignOff.status === 'signed_off'
                  ? 'Owner Signed Off'
                  : 'Pending Owner Sign-Off'}
              </StatusBadge>
            </div>
          }
        >
          <InlineAlert tone={complianceReport.ownerSignOff.status === 'signed_off' ? 'info' : 'warning'}>
            <div className="flex flex-wrap items-center justify-between gap-2 w-full">
              <span>{complianceReport.ownerSignOff.requiredNotice}</span>
              {canEdit && (
                <div className="flex items-center gap-2 shrink-0">
                  {complianceReport.ownerSignOff.status === 'signed_off' ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        const next = {
                          ...privForm,
                          complianceSpecVersion: COMPLIANCE_SPEC_VERSION,
                          ownerSignOffAt: '',
                          ownerSignOffBy: '',
                        };
                        setPrivForm(next);
                        void onSaveSection('privacy', next);
                      }}
                    >
                      Clear Sign-Off
                    </Button>
                  ) : (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        const next = {
                          ...privForm,
                          complianceSpecVersion: COMPLIANCE_SPEC_VERSION,
                          ownerSignOffAt: new Date().toISOString(),
                          ownerSignOffBy: signOffName,
                        };
                        setPrivForm(next);
                        void onSaveSection('privacy', next);
                      }}
                      icon={<ClipboardCheck className="h-3.5 w-3.5" />}
                    >
                      Sign Off ({COMPLIANCE_SPEC_VERSION})
                    </Button>
                  )}
                </div>
              )}
            </div>
          </InlineAlert>

          {complianceReport.ownerSignOff.signedOffAt && (
            <div className="text-xs text-slate-600 dark:text-slate-300">
              Last signed off by <strong>{complianceReport.ownerSignOff.signedOffBy}</strong> on{' '}
              <span className="font-mono">{complianceReport.ownerSignOff.signedOffAt.slice(0, 10)}</span>{' '}
              (spec <span className="font-mono">{COMPLIANCE_SPEC_VERSION}</span>).
            </div>
          )}

          <div className="divide-y divide-slate-200/70 rounded-xl border border-slate-200/80 dark:divide-white/[0.06] dark:border-white/[0.08]">
            {complianceReport.checks.map(chk => (
              <div key={chk.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-xs">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">{chk.title}</span>
                    {chk.requiresOwnerSignOff && (
                      <span className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                        · Owner confirmation required
                      </span>
                    )}
                  </div>
                  <p className="text-slate-600 dark:text-slate-300">{chk.message}</p>
                  {chk.remediation && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Action: {chk.remediation}
                    </p>
                  )}
                </div>
                <StatusBadge
                  tone={chk.status === 'pass' ? 'success' : chk.status === 'warning' ? 'warning' : 'danger'}
                >
                  {chk.status}
                </StatusBadge>
              </div>
            ))}
          </div>
        </SectionCard>

        <SectionCard
          title="Data Retention & Statutory Privacy Governance"
          subtitle="Retention lifetimes for financial ledgers, audit trails, messaging logs, and marketing consent gating."
          actions={
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setCurrentView('consent-management')}
                icon={<ShieldCheck className="h-3.5 w-3.5" />}
              >
                Consent Registry
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setCurrentView('communications-inbox')}
                icon={<ExternalLink className="h-3.5 w-3.5" />}
              >
                Comms Inbox
              </Button>
            </div>
          }
        >
          <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
            <FieldRow label="Financial Record Retention (Years)">
              <input
                type="number"
                min={1}
                max={30}
                disabled={!canEdit}
                value={privForm.financialRetentionYears}
                onChange={e =>
                  setPrivForm(f => ({
                    ...f,
                    financialRetentionYears: Math.max(1, Number(e.target.value) || 7),
                  }))
                }
                className="app-input app-input-mono tabular-nums"
              />
            </FieldRow>
            <FieldRow label="Audit Trail Retention (Years)">
              <input
                type="number"
                min={1}
                max={30}
                disabled={!canEdit}
                value={privForm.auditRetentionYears}
                onChange={e =>
                  setPrivForm(f => ({
                    ...f,
                    auditRetentionYears: Math.max(1, Number(e.target.value) || 7),
                  }))
                }
                className="app-input app-input-mono tabular-nums"
              />
            </FieldRow>
            <FieldRow label="Comms Log Retention (Days)">
              <input
                type="number"
                min={30}
                max={3650}
                disabled={!canEdit}
                value={privForm.communicationLogRetentionDays}
                onChange={e =>
                  setPrivForm(f => ({
                    ...f,
                    communicationLogRetentionDays: Math.max(30, Number(e.target.value) || 365),
                  }))
                }
                className="app-input app-input-mono tabular-nums"
              />
            </FieldRow>
            <FieldRow label="Payroll Bank Clearing Format">
              <select
                disabled={!canEdit}
                value={privForm.payrollBankClearingFormat || 'csv'}
                onChange={e =>
                  setPrivForm(f => ({
                    ...f,
                    payrollBankClearingFormat: e.target.value === 'txt' ? 'txt' : 'csv',
                  }))
                }
                className="app-input"
              >
                <option value="csv">Standard CSV</option>
                <option value="txt">Pipe-Delimited TXT</option>
              </select>
            </FieldRow>
          </div>

          <FieldRow label="Data Controller Contact Email">
            <input
              type="email"
              disabled={!canEdit}
              value={privForm.dataControllerEmail}
              onChange={e => setPrivForm(f => ({ ...f, dataControllerEmail: e.target.value }))}
              placeholder="privacy@primeprinting.mw"
              className="app-input"
            />
          </FieldRow>

          <FieldRow label="Customer Privacy Notice">
            <textarea
              rows={3}
              disabled={!canEdit}
              value={privForm.privacyNoticeText}
              onChange={e => setPrivForm(f => ({ ...f, privacyNoticeText: e.target.value }))}
              className="app-input"
            />
          </FieldRow>

          <ToggleRow
            label="Enforce Marketing Opt-In Consent"
            description="Requires explicit customer opt-in before sending promotional WhatsApp, SMS, or Email campaigns."
            checked={privForm.enforceMarketingOptInConsent}
            disabled={!canEdit}
            onChange={next =>
              setPrivForm(f => ({ ...f, enforceMarketingOptInConsent: next }))
            }
          />

          <SectionSaveBar
            canEdit={canEdit}
            dirty={dirtyPriv}
            saving={savingSection === 'privacy'}
            onReset={() => setPrivForm(s.privacy)}
            onSave={() => void onSaveSection('privacy', privForm)}
          />
        </SectionCard>
      </div>
    );
  }

  // ── 34 · Backup & Recovery ──────────────────────────────────────────────────
  if (destinationId === 'backup_recovery') {
    return (
      <div className="space-y-5">
        <SectionCard
          title="Authoritative Server Database Snapshots (PostgreSQL)"
          subtitle="Full server-side PostgreSQL backup archives with configurable retention and restore readiness telemetry."
          actions={
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                loading={loadingBackups}
                onClick={() => void loadBackups()}
                icon={<RefreshCw className="h-3.5 w-3.5" />}
              >
                Refresh
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={!canWriteAdmin}
                loading={creatingBackup}
                onClick={() => void handleCreateServerBackup()}
                icon={<HardDrive className="h-3.5 w-3.5" />}
              >
                Create Server Snapshot
              </Button>
            </div>
          }
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Snapshot Archives
              </div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {backups.length}
              </div>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Backup Engine Status
              </div>
              <div className="mt-1">
                <StatusBadge
                  tone={
                    backupStatus?.ok === true
                      ? 'success'
                      : backupStatus?.status === 'external_managed_unverified' || backupStatus?.status === 'stale'
                        ? 'warning'
                        : 'danger'
                  }
                  showIcon
                >
                  {backupStatus?.status === 'external_managed_unverified'
                    ? 'External PITR Unverified'
                    : backupStatus?.status === 'stale'
                      ? 'Stale Backup'
                      : backupStatus?.status === 'missing'
                        ? 'No Backups Found'
                        : backupStatus?.ok === true
                          ? backupStatus?.mode === 'cloud-postgres'
                            ? 'Snapshot Verified'
                            : 'Healthy'
                          : 'Unknown'}
                </StatusBadge>
              </div>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Restore Readiness
              </div>
              <div className="mt-1">
                <StatusBadge tone={restoreReadiness?.canRestore === true ? 'success' : 'warning'} showIcon>
                  {restoreReadiness?.canRestore === true ? 'Ready for Drill' : 'Attention Required'}
                </StatusBadge>
              </div>
            </div>
          </div>

          {backupStatus && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
                <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Local vs Off-Site
                </div>
                <div className="mt-1 text-xs font-medium text-slate-800 dark:text-slate-200">
                  Local: {backupStatus.local?.status ?? backupStatus.status} · Remote:{' '}
                  {backupStatus.remote?.status ?? 'unconfigured'}
                </div>
              </div>
              <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
                <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Attachment Snapshot
                </div>
                <div className="mt-1 font-mono text-xs text-slate-800 dark:text-slate-200">
                  {backupStatus.attachments?.snapshotPresent
                    ? `${backupStatus.attachments.archivedFileCount ?? 0} file(s) archived`
                    : 'Not captured yet'}
                </div>
              </div>
              <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
                <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Last Verification
                </div>
                <div className="mt-1 font-mono text-xs text-slate-800 dark:text-slate-200">
                  {backupStatus.verification?.lastVerifiedAt
                    ? `${backupStatus.verification.lastVerifiedOk ? 'Verified' : 'Failed'} (${new Date(backupStatus.verification.lastVerifiedAt).toLocaleString()})`
                    : 'Pending first check'}
                </div>
              </div>
              <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
                <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Automated Schedule
                </div>
                <div className="mt-1 text-xs text-slate-800 dark:text-slate-200">
                  {backupStatus.scheduler?.enabled
                    ? `Every ${backupStatus.scheduler.intervalHours}h${backupStatus.scheduler.consecutiveFailures > 0 ? ` · ${backupStatus.scheduler.consecutiveFailures} failure(s)` : ''}`
                    : 'Disabled'}
                </div>
              </div>
              {backupStatus.storageDurability && (
                <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
                  <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Storage Durability
                  </div>
                  <div className="mt-1 text-xs text-slate-800 dark:text-slate-200">
                    {backupStatus.storageDurability.overallStatus === 'ok'
                      ? 'Verified persistent mounts'
                      : backupStatus.storageDurability.overallStatus === 'error'
                        ? 'Storage error — check mounts'
                        : 'Unverified mount (verify host)'}
                  </div>
                </div>
              )}
              {backupStatus.databaseLock && (
                <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
                  <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Instance Lock
                  </div>
                  <div className="mt-1 text-xs text-slate-800 dark:text-slate-200">
                    {!backupStatus.databaseLock.active
                      ? 'External / in-memory'
                      : backupStatus.databaseLock.ownershipLost
                        ? 'Ownership lost'
                        : backupStatus.databaseLock.heartbeatHealthy
                          ? `Healthy (PID ${backupStatus.databaseLock.pid})`
                          : 'Heartbeat degraded'}
                  </div>
                </div>
              )}
            </div>
          )}

          {backupStatus?.scheduler?.stateCorrupted && (
            <InlineAlert tone="error">
              Backup state file was corrupted and recovered conservatively:{' '}
              {backupStatus.scheduler.stateCorruptionReason || 'Verify latest backup manually.'}
            </InlineAlert>
          )}

          {backupStatus?.scheduler?.lastFailureReason && (
            <InlineAlert tone="error">
              Last backup failure ({backupStatus.scheduler.lastFailureAt ? new Date(backupStatus.scheduler.lastFailureAt).toLocaleString() : 'recent'}):{' '}
              {backupStatus.scheduler.lastFailureReason}
            </InlineAlert>
          )}

          {lastBackupDrill && (
            <InlineAlert tone={lastBackupDrill.ok ? 'success' : 'error'}>
              <span className="font-mono font-semibold">{lastBackupDrill.fileName}</span>
              {' — '}
              {lastBackupDrill.message}
            </InlineAlert>
          )}

          {backups.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No server backup archives found yet. Click “Create Server Snapshot” to generate an archive with a SHA-256 integrity manifest.
            </p>
          ) : (
            <div className="surface overflow-hidden">
              <div className="overflow-x-auto">
                <table className="data-table data-table-compact">
                  <thead>
                    <tr>
                      <th>Archive File</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {backups.map(fileName => (
                      <tr key={fileName}>
                        <td className="font-mono text-slate-800 dark:text-slate-200">{fileName}</td>
                        <td className="text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={!canWriteAdmin}
                              loading={verifyingFile === fileName}
                              onClick={() => void handleVerifyBackup(fileName)}
                            >
                              Verify
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={!canWriteAdmin}
                              loading={testingRestoreFile === fileName}
                              onClick={() => void handleTestRestore(fileName)}
                            >
                              Test Restore
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={!canWriteAdmin}
                              onClick={() => void handleDownloadBackup(fileName)}
                              icon={<Download className="h-3.5 w-3.5" />}
                            >
                              Download
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 border-t border-slate-200 pt-4 dark:border-white/10 md:grid-cols-3">
            <FieldRow label="Backup Interval (Hours)">
              <input
                type="number"
                min={1}
                max={168}
                disabled={!canEdit}
                value={sysForm.backupFrequencyHours}
                onChange={e =>
                  setSysForm(f => ({
                    ...f,
                    backupFrequencyHours: Math.max(1, Number(e.target.value) || 24),
                  }))
                }
                className="app-input app-input-mono tabular-nums"
              />
            </FieldRow>
            <FieldRow label="Retention Count">
              <input
                type="number"
                min={1}
                max={100}
                disabled={!canEdit}
                value={sysForm.backupRetentionCount}
                onChange={e =>
                  setSysForm(f => ({
                    ...f,
                    backupRetentionCount: Math.max(1, Number(e.target.value) || 14),
                  }))
                }
                className="app-input app-input-mono tabular-nums"
              />
            </FieldRow>
            <div className="flex flex-col justify-end gap-2">
              <ToggleRow
                label="Automatic Scheduled Backups"
                checked={sysForm.autoBackupEnabled}
                disabled={!canEdit}
                onChange={next => setSysForm(f => ({ ...f, autoBackupEnabled: next }))}
              />
            </div>
          </div>

          <ToggleRow
            label="Include Attachments & Brand Assets in Backup"
            description="Bundles uploaded document attachments and media assets into scheduled server snapshots."
            checked={sysForm.includeAttachmentsInBackup}
            disabled={!canEdit}
            onChange={next => setSysForm(f => ({ ...f, includeAttachmentsInBackup: next }))}
          />

          <SectionSaveBar
            canEdit={canEdit}
            dirty={dirtySys}
            saving={savingSection === 'systemAdmin'}
            onReset={() => setSysForm(s.systemAdmin)}
            onSave={() => void onSaveSection('systemAdmin', sysForm)}
          />
        </SectionCard>

        {(canWriteAdmin || canReadAudit) && securityOverview && (
          <SectionCard
            title="System Continuity, Security & Operational Health"
            subtitle="Live checks distinguishing Informational, Warning, Critical, Confirmed Financial Discrepancies, and Unresolved Historical Exceptions."
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
                <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Audit Hash Chain
                </div>
                <div className="mt-1">
                  <StatusBadge tone={securityOverview.auditChain?.ok ? 'success' : 'danger'} showIcon>
                    {securityOverview.auditChain?.ok
                      ? `${securityOverview.auditChain.checkedCount} verified`
                      : `${securityOverview.auditChain?.brokenLinkCount ?? 0} broken`}
                  </StatusBadge>
                </div>
              </div>
              <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
                <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Schema Migrations
                </div>
                <div className="mt-1">
                  <StatusBadge tone={securityOverview.migrations?.ok ? 'success' : 'danger'} showIcon>
                    {securityOverview.migrations?.appliedCount ?? 0}/{securityOverview.migrations?.diskCount ?? 0} synced
                  </StatusBadge>
                </div>
              </div>
              <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
                <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Failed Jobs / Email
                </div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {securityOverview.jobs?.emailQueue?.failed ?? 0} email · {securityOverview.jobs?.recurringFailuresRecent ?? 0} recurring
                </div>
              </div>
              <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
                <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Failed Logins (24h)
                </div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                  {securityOverview.jobs?.failedLoginAttempts24h ?? 0}
                </div>
              </div>
            </div>

            {securityOverview.reconciliation?.classification === 'historical_exception' && (
              <InlineAlert tone="warning">
                <strong>Unresolved Historical Exception:</strong> {securityOverview.reconciliation.detail}
              </InlineAlert>
            )}
            {securityOverview.reconciliation?.classification === 'discrepancy' && (
              <InlineAlert tone="error">
                <strong>Confirmed Financial Discrepancy:</strong> {securityOverview.reconciliation.detail}
              </InlineAlert>
            )}

            <div className="surface overflow-hidden">
              <div className="overflow-x-auto">
                <table className="data-table data-table-compact">
                  <thead>
                    <tr>
                      <th>Check</th>
                      <th>Classification</th>
                      <th>Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(securityOverview.health?.checks || []).map((c: any) => (
                      <tr key={c.name}>
                        <td className="font-mono text-xs text-slate-800 dark:text-slate-200">{c.name}</td>
                        <td>
                          <StatusBadge
                            tone={
                              c.severity === 'critical'
                                ? 'danger'
                                : c.severity === 'warning' || c.severity === 'historical_exception'
                                  ? 'warning'
                                  : 'success'
                            }
                            showIcon
                          >
                            {c.severity === 'historical_exception'
                              ? 'Historical Exception'
                              : c.severity === 'critical'
                                ? 'Critical'
                                : c.severity === 'warning'
                                  ? 'Warning'
                                  : 'Informational'}
                          </StatusBadge>
                        </td>
                        <td className="text-xs text-slate-600 dark:text-slate-300">{c.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 border-t border-slate-200 pt-3 dark:border-white/10 md:grid-cols-2">
              <div className="text-xs text-slate-600 dark:text-slate-300">
                <div className="font-semibold text-slate-800 dark:text-slate-100">Available Offline</div>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {(securityOverview.offlineCapabilities?.supported || []).map((item: string) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
              <div className="text-xs text-slate-600 dark:text-slate-300">
                <div className="font-semibold text-slate-800 dark:text-slate-100">Requires Server Connection</div>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {(securityOverview.offlineCapabilities?.requiresConnection || []).map((item: string) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            </div>
          </SectionCard>
        )}

        <SectionCard
          title="Browser Read Snapshot & Preferences (Non-Authoritative)"
          subtitle="Diagnostic read-only JSON export and browser preference reset. Financial records always remain authoritative in server PostgreSQL."
        >
          <InlineAlert tone="warning">
            Reloading or importing only refreshes from the server or applies display preferences; local JSON never overwrites financial ledger data.
          </InlineAlert>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              variant="secondary"
              size="sm"
              onClick={exportDataToJson}
              icon={<Download className="h-3.5 w-3.5" />}
            >
              Export Read Snapshot
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              icon={<Upload className="h-3.5 w-3.5" />}
            >
              Import Display Prefs
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json"
              className="hidden"
              onChange={e => void handleImportJson(e)}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                const ok = await appDialog.confirm({
                  title: 'Reload from Server Ledger',
                  message: 'Clear local display preferences and re-fetch authoritative company records from the server?',
                  confirmLabel: 'Reload from Server',
                  destructive: false,
                });
                if (ok) resetToDemoData();
              }}
              icon={<RotateCcw className="h-3.5 w-3.5" />}
            >
              Reload from Server
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={async () => {
                const ok = await appDialog.confirm({
                  title: 'Clear Browser Preferences',
                  message: 'Clear saved browser preferences and refresh financial lists from the server?',
                  confirmLabel: 'Clear Prefs & Refresh',
                  destructive: true,
                });
                if (ok) clearAllData();
              }}
              icon={<Trash2 className="h-3.5 w-3.5" />}
            >
              Clear Prefs & Refresh
            </Button>
          </div>
        </SectionCard>
      </div>
    );
  }

  // ── 35 · About & Licensing ──────────────────────────────────────────────────
  if (destinationId === 'about_licensing') {
    return (
      <div className="space-y-5">
        <SectionCard
          title="Workspace Metadata & Licensing"
          subtitle="Active company tenant identifier, application release build, and subscription telemetry."
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setCurrentView('system-admin')}
              icon={<ExternalLink className="h-3.5 w-3.5" />}
            >
              Open System Administration
            </Button>
          }
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Application Build
              </div>
              <div className="mt-1 font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                {payload.environmentStatus.appVersion || '2026.1'}
              </div>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Tenant Company ID / Slug
              </div>
              <div className="mt-1 font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                #{payload.companyId} · {payload.slug}
              </div>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Base Currency / Locale
              </div>
              <div className="mt-1 font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                {s.currencies.baseCurrency} ({s.currencies.currencySymbol}) · {s.organization.locale}
              </div>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="text-2xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Session Role
              </div>
              <div className="mt-1 font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                {payload.role}
              </div>
            </div>
          </div>
        </SectionCard>

        <SectionCard
          title="Release History & Subscriptions"
          subtitle="Recorded release versions and active tenant plan state."
        >
          <ReleaseManager />
        </SectionCard>
      </div>
    );
  }

  // ── 36 · System Diagnostics ─────────────────────────────────────────────────
  const referralInvariantOk =
    s.referral.refereeDiscountPercent === 5 &&
    s.referral.referrerRewardPercent === 5 &&
    s.referral.walletSpendOnly === true &&
    s.referral.walletNonWithdrawable === true;
  const aiInvariantOk =
    s.ai.aiMakerCheckerEnforced && s.ai.aiAbstainWhenUngrounded && s.ai.aiMemoryContextOnly;

  const diagnosticChecks = [
    {
      label: 'PostgreSQL Row-Level Security Isolation',
      ok: payload.environmentStatus.rlsActive,
      detail: payload.environmentStatus.rlsActive ? 'Active on company tables' : 'Not detected',
    },
    {
      label: 'Payment Accounts Configured',
      ok: payload.tables.paymentAccounts.length > 0,
      detail: `${payload.tables.paymentAccounts.length} payment account(s)`,
    },
    {
      label: 'Locations & Warehouses Configured',
      ok: payload.tables.warehouses.length > 0,
      detail: `${payload.tables.warehouses.length} warehouse(s) · Default ${s.locations.defaultWarehouseCode}`,
    },
    {
      label: 'Finishing Catalog Configured',
      ok: payload.tables.finishingOptions.length > 0,
      detail: `${payload.tables.finishingOptions.length} finishing service(s)`,
    },
    {
      label: 'Referral 5% / Spend-Only Wallet Invariant',
      ok: referralInvariantOk,
      detail: referralInvariantOk ? '5% discount · 5% reward · Spend-only locked' : 'Invariant mismatch',
    },
    {
      label: 'AI Maker-Checker & Grounding Guardrails',
      ok: aiInvariantOk,
      detail: aiInvariantOk ? 'Maker-checker & abstention enforced' : 'Verify AI governance flags',
    },
  ];

  return (
    <div className="space-y-5">
      <SectionCard
        title="Authoritative Configuration Integrity Check"
        subtitle="Real-time verification of domain tables, tenant isolation, and locked commercial/AI guardrails."
        actions={
          <div className="flex items-center gap-2 text-2xs text-slate-500 dark:text-slate-400">
            <Activity className="h-3.5 w-3.5 text-emerald-600" />
            <span>
              {SETTINGS_CATEGORIES.reduce((sum, cat) => sum + cat.destinations.length, 0)} Destinations Indexed
            </span>
          </div>
        }
      >
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {diagnosticChecks.map(item => (
            <div
              key={item.label}
              className="flex items-start justify-between gap-3 rounded-md border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 dark:border-white/10 dark:bg-white/[0.02]"
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                  {item.label}
                </div>
                <div className="text-2xs text-slate-500 dark:text-slate-400">{item.detail}</div>
              </div>
              {item.ok ? (
                <StatusBadge tone="success" showIcon>
                  OK
                </StatusBadge>
              ) : (
                <StatusBadge tone="warning" showIcon>
                  Review
                </StatusBadge>
              )}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3 pt-2 sm:grid-cols-4">
          <div className="rounded-md border border-slate-200 px-3 py-2 text-2xs dark:border-white/10">
            <span className="text-slate-500 dark:text-slate-400">Gemini AI Key: </span>
            <span className="font-semibold text-slate-800 dark:text-slate-100">
              {payload.environmentStatus.geminiConfigured ? 'Configured' : 'Unset'}
            </span>
          </div>
          <div className="rounded-md border border-slate-200 px-3 py-2 text-2xs dark:border-white/10">
            <span className="text-slate-500 dark:text-slate-400">Twilio SMS/WA: </span>
            <span className="font-semibold text-slate-800 dark:text-slate-100">
              {payload.environmentStatus.twilioConfigured ? 'Configured' : 'Unset'}
            </span>
          </div>
          <div className="rounded-md border border-slate-200 px-3 py-2 text-2xs dark:border-white/10">
            <span className="text-slate-500 dark:text-slate-400">SMTP Mailer: </span>
            <span className="font-semibold text-slate-800 dark:text-slate-100">
              {payload.environmentStatus.smtpConfigured ? 'Configured' : 'Unset'}
            </span>
          </div>
          <div className="rounded-md border border-slate-200 px-3 py-2 text-2xs dark:border-white/10">
            <span className="text-slate-500 dark:text-slate-400">SimpleFIN Bank: </span>
            <span className="font-semibold text-slate-800 dark:text-slate-100">
              {payload.environmentStatus.simplefinConfigured ? 'Configured' : 'Unset'}
            </span>
          </div>
        </div>
      </SectionCard>

      <HealthDashboard embedded />
    </div>
  );
};
