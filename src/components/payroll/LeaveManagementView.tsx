import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  XCircle,
  Plus,
  RefreshCw,
  User,
  AlertTriangle,
  X,
  FileText,
  Check,
  Ban,
} from 'lucide-react';
import {
  Button,
  CompactStatusPill,
  CompactTransactionCard,
  CompactTxnMeta,
  formatCompactTxnDate,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  LoadingState,
  PageHeader,
} from '../common/ui';
import { ContentReveal } from '../animation';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { leaveApi } from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { appDialog, StatusBadge } from '../../design-system';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';

interface LeaveType {
  id: number;
  code: string;
  name: string;
  accrualDays: number;
  maxCarryForward: number;
  isPaid: boolean;
  isActive: boolean;
}

interface LeaveRequest {
  id: number;
  employeeId: number;
  employeeName?: string;
  leaveTypeId: number;
  leaveTypeName?: string;
  startDate: string;
  endDate: string;
  daysRequested: number;
  reason: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  approvedBy: number | null;
  approvedAt: string | null;
  rejectionReason: string | null;
  createdAt: string;
}

interface LeaveBalance {
  id: number;
  employeeId: number;
  leaveTypeId: number;
  leaveTypeName: string;
  year: number;
  openingBalance: number;
  accrued: number;
  taken: number;
  adjusted: number;
  remaining: number;
}

export const LeaveManagementView: React.FC = () => {
  const { employees, triggerShortcutNotice } = useAccounting();
  const { activeCompany, hasPermission } = useAuth();
  const canWrite = hasPermission('payroll:write');
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 1200;

  const initialCache = useMemo(
    () =>
      getViewCache<{ types: LeaveType[]; requests: LeaveRequest[] }>(
        'leave-management:list',
        activeCompany?.id
      ),
    [activeCompany?.id]
  );
  const [types, setTypes] = useState<LeaveType[]>(() => initialCache?.types ?? []);
  const [requests, setRequests] = useState<LeaveRequest[]>(() => initialCache?.requests ?? []);
  const [loading, setLoading] = useState(() => !initialCache);
  const [statusFilter, setStatusFilter] = useState<string>('all');

  // Modals
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [showTypeModal, setShowTypeModal] = useState(false);
  const [rejectingRequest, setRejectingRequest] = useState<LeaveRequest | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // New Request Form
  const today = new Date().toISOString().slice(0, 10);
  const [newRequest, setNewRequest] = useState({
    employeeId: employees[0]?.id ? String(employees[0].id) : '',
    leaveTypeId: '',
    startDate: today,
    endDate: today,
    daysRequested: 1,
    reason: '',
  });

  // New Type Form
  const [newType, setNewType] = useState({
    code: '',
    name: '',
    accrualDays: 21,
    maxCarryForward: 5,
    isPaid: true,
  });

  const loadData = useCallback(async () => {
    if (!getViewCache('leave-management:list', activeCompany?.id)) {
      setLoading(true);
    }
    try {
      const [tRes, rRes] = await Promise.all([
        leaveApi.types(),
        leaveApi.requests(),
      ]);
      const fetchedTypes = tRes.leaveTypes || [];
      const fetchedRequests = rRes.requests || [];
      setTypes(fetchedTypes);
      setRequests(fetchedRequests);
      setViewCache(
        'leave-management:list',
        { types: fetchedTypes, requests: fetchedRequests },
        activeCompany?.id
      );
      if (!newRequest.leaveTypeId && fetchedTypes.length > 0) {
        setNewRequest(prev => ({ ...prev, leaveTypeId: String(fetchedTypes[0].id) }));
      }
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to load leave records', 'error');
    } finally {
      setLoading(false);
    }
  }, [triggerShortcutNotice, newRequest.leaveTypeId, activeCompany?.id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRequest.employeeId || !newRequest.leaveTypeId || !newRequest.startDate || !newRequest.endDate) {
      triggerShortcutNotice('All required fields must be provided', 'error');
      return;
    }

    try {
      await leaveApi.createRequest({
        employeeId: Number(newRequest.employeeId),
        leaveTypeId: Number(newRequest.leaveTypeId),
        startDate: newRequest.startDate,
        endDate: newRequest.endDate,
        daysRequested: Number(newRequest.daysRequested),
        reason: newRequest.reason || undefined,
      });
      triggerShortcutNotice('Leave request submitted successfully');
      setShowRequestModal(false);
      setNewRequest(prev => ({
        ...prev,
        reason: '',
        daysRequested: 1,
      }));
      await loadData();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to submit leave request', 'error');
    }
  };

  const handleCreateType = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newType.code.trim() || !newType.name.trim()) {
      triggerShortcutNotice('Code and Name are required', 'error');
      return;
    }

    try {
      await leaveApi.createType({
        code: newType.code,
        name: newType.name,
        accrualDays: Number(newType.accrualDays),
        maxCarryForward: Number(newType.maxCarryForward),
        isPaid: Boolean(newType.isPaid),
      });
      triggerShortcutNotice(`Leave type ${newType.name} created`);
      setShowTypeModal(false);
      setNewType({ code: '', name: '', accrualDays: 21, maxCarryForward: 5, isPaid: true });
      await loadData();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to create leave type', 'error');
    }
  };

  const handleApprove = async (req: LeaveRequest) => {
    const confirmed = await appDialog.confirm({
      title: 'Approve Leave Request',
      message: `Approve leave request for ${req.employeeName || getEmpName(req.employeeId)} (${req.daysRequested} days)?`,
      confirmLabel: 'Approve Leave',
      tone: 'emerald',
    });
    if (!confirmed) return;
    try {
      await leaveApi.approveRequest(req.id);
      triggerShortcutNotice(`Leave request #${req.id} approved`);
      await loadData();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to approve leave request', 'error');
    }
  };

  const handleConfirmReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectingRequest) return;
    try {
      await leaveApi.rejectRequest(rejectingRequest.id, rejectReason.trim() || 'Rejected by supervisor');
      triggerShortcutNotice(`Leave request #${rejectingRequest.id} rejected`);
      setRejectingRequest(null);
      setRejectReason('');
      await loadData();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to reject leave request', 'error');
    }
  };

  const handleCancel = async (req: LeaveRequest) => {
    const confirmed = await appDialog.confirm({
      title: 'Cancel Leave Request',
      message: `Cancel leave request #${req.id}?`,
      confirmLabel: 'Cancel Request',
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await leaveApi.cancelRequest(req.id);
      triggerShortcutNotice(`Leave request #${req.id} cancelled`);
      await loadData();
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to cancel leave request', 'error');
    }
  };

  const pendingCount = requests.filter(r => r.status === 'pending').length;
  const approvedCount = requests.filter(r => r.status === 'approved').length;
  const rejectedCount = requests.filter(r => r.status === 'rejected').length;

  const filteredRequests = requests.filter(r => {
    if (statusFilter === 'all') return true;
    return r.status === statusFilter;
  });

  const getEmpName = (empId: number) => {
    const e = employees.find(emp => Number(emp.id) === empId);
    return e ? `${e.firstName} ${e.lastName}` : `Employee #${empId}`;
  };

  const renderBadge = (status: string) => {
    switch (status) {
      case 'pending':
        return <StatusBadge tone="warning" showIcon>Pending Review</StatusBadge>;
      case 'approved':
        return <StatusBadge tone="success" showIcon>Approved</StatusBadge>;
      case 'rejected':
        return <StatusBadge tone="danger" showIcon>Rejected</StatusBadge>;
      case 'cancelled':
        return <StatusBadge tone="neutral">Cancelled</StatusBadge>;
      default:
        return <StatusBadge tone="neutral">{status}</StatusBadge>;
    }
  };

  return (
    <div className="p-4 min-[600px]:p-6 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <PageHeader
          title="Leave & Absence Management"
          subtitle="Track annual leave, sick days, compassionate leave and statutory entitlements."
          icon={<Calendar className="h-5 w-5" />}
        />

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={loadData}
            disabled={loading}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
            title="Refresh list"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {canWrite && (
            <>
              <button
                onClick={() => setShowTypeModal(true)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold text-xs"
              >
                + Leave Types
              </button>
              <button
                onClick={() => setShowRequestModal(true)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-sm transition-all"
              >
                <Plus className="w-4 h-4" />
                <span>New Leave Request</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* KPI Cards — PrimeERPsystem Rounding Analytics card design */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
        {[
          {
            label: 'Pending Sign-off',
            value: pendingCount,
            sub: 'Awaiting management approval',
            Icon: Clock,
            borderColor: 'var(--color-gold-500)',
            iconBg: 'var(--color-gold-100)',
            iconColor: 'var(--color-gold-500)',
            onClick: () => setStatusFilter(prev => prev === 'pending' ? 'all' : 'pending'),
            active: statusFilter === 'pending',
          },
          {
            label: 'Approved Requests',
            value: approvedCount,
            sub: 'Deducted from employee balances',
            Icon: CheckCircle2,
            borderColor: 'var(--color-success)',
            iconBg: 'color-mix(in srgb, var(--color-success) 10%, transparent)',
            iconColor: 'var(--color-success)',
            onClick: () => setStatusFilter(prev => prev === 'approved' ? 'all' : 'approved'),
            active: statusFilter === 'approved',
          },
          {
            label: 'Rejected Requests',
            value: rejectedCount,
            sub: 'Declined or non-conforming requests',
            Icon: XCircle,
            borderColor: 'var(--color-danger)',
            iconBg: 'color-mix(in srgb, var(--color-danger) 8%, transparent)',
            iconColor: 'var(--color-danger)',
            onClick: () => setStatusFilter(prev => prev === 'rejected' ? 'all' : 'rejected'),
            active: statusFilter === 'rejected',
          },
        ].map(card => (
          <div
            key={card.label}
            onClick={card.onClick}
            style={{
              background: 'var(--color-surface)',
              padding: '12px 16px',
              borderRadius: 12,
              boxShadow: card.active
                ? `0 1px 3px rgb(0 0 0 / 0.04), 0 0 0 2px ${card.borderColor}`
                : '0 1px 3px rgb(0 0 0 / 0.04)',
              border: '1.4px solid var(--color-line)',
              borderLeft: `4px solid ${card.borderColor}`,
              display: 'flex',
              alignItems: 'center',
              gap: 16,
              cursor: 'pointer',
            }}
          >
            <div style={{ padding: 10, borderRadius: 9, background: card.iconBg, color: card.iconColor, flexShrink: 0 }}>
              <card.Icon size={20} />
            </div>
            <div style={{ minWidth: 0 }}>
              <p style={{ fontSize: 10, fontWeight: 700, color: 'var(--color-fg-subtle)', textTransform: 'uppercase', letterSpacing: -0.01, margin: '0 0 4px' }}>
                {card.label}
              </p>
              <p style={{ fontSize: 18, fontWeight: 600, color: 'var(--color-fg)', margin: 0 }}>{card.value}</p>
              <p style={{ fontSize: 10, color: 'var(--color-fg-subtle)', margin: '2px 0 0' }}>{card.sub}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs font-medium w-full min-[600px]:w-fit overflow-x-auto">
        {[
          { id: 'all', label: `All Requests (${requests.length})` },
          { id: 'pending', label: `Pending (${pendingCount})` },
          { id: 'approved', label: `Approved (${approvedCount})` },
          { id: 'rejected', label: `Rejected (${rejectedCount})` },
          { id: 'cancelled', label: 'Cancelled' },
        ].map(tab => (
          <button
            key={tab.id}
            onClick={() => setStatusFilter(tab.id)}
            className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
              statusFilter === tab.id
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-bold shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Requests Table / Mobile Cards */}
      <ContentReveal
        loading={loading && requests.length === 0}
        fallback={<LoadingState label="Loading leave requests..." rows={5} />}
        revealKey="leave-requests-list"
      >
      {isMobileLayout ? (
        <div className="compact-txn-list">
          {filteredRequests.length === 0 ? (
            <div className="surface p-6 text-center text-xs text-slate-400">
              No leave requests found matching current filter.
            </div>
          ) : (
            filteredRequests.map(req => (
              <CompactTransactionCard
                key={req.id}
                primaryId={req.employeeName || getEmpName(req.employeeId)}
                subtitle={req.leaveTypeName || 'Leave'}
                badge={
                  req.status === 'pending' ? (
                    <CompactStatusPill tone="open">Pending Review</CompactStatusPill>
                  ) : req.status === 'approved' ? (
                    <CompactStatusPill tone="paid">Approved</CompactStatusPill>
                  ) : req.status === 'rejected' ? (
                    <CompactStatusPill tone="danger">Rejected</CompactStatusPill>
                  ) : req.status === 'cancelled' ? (
                    <CompactStatusPill tone="neutral">Cancelled</CompactStatusPill>
                  ) : (
                    <CompactStatusPill tone="neutral">{req.status}</CompactStatusPill>
                  )
                }
                muted={req.status === 'cancelled'}
                amount={`${req.daysRequested}d`}
                amountTone={req.status === 'pending' ? 'open' : 'neutral'}
                meta={
                  <CompactTxnMeta
                    items={[
                      `${formatCompactTxnDate(req.startDate)} → ${formatCompactTxnDate(req.endDate)}`,
                      req.reason ? `Reason: ${req.reason}` : null,
                      req.rejectionReason ? `Rejection Note: ${req.rejectionReason}` : null,
                    ]}
                  />
                }
                actions={
                  canWrite ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {req.status === 'pending' && (
                        <>
                          <Button size="sm" variant="emerald" onClick={() => handleApprove(req)} icon={<Check className="w-3 h-3" />}>
                            Approve
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => {
                              setRejectingRequest(req);
                              setRejectReason('');
                            }}
                            icon={<Ban className="w-3 h-3" />}
                          >
                            Reject
                          </Button>
                        </>
                      )}
                      {req.status !== 'cancelled' && req.status !== 'rejected' && (
                        <Button size="sm" variant="secondary" onClick={() => handleCancel(req)}>
                          Cancel
                        </Button>
                      )}
                    </div>
                  ) : undefined
                }
              />
            ))
          )}
        </div>
      ) : (
        <div className="surface overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Leave Type</th>
                  <th>Dates</th>
                  <th>Days</th>
                  <th>Reason</th>
                  <th>Status</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredRequests.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-400">
                      No leave requests found matching current filter.
                    </td>
                  </tr>
                ) : (
                  filteredRequests.map(req => (
                    <tr key={req.id}>
                      <td className="font-semibold text-slate-900 dark:text-slate-100">
                        {req.employeeName || getEmpName(req.employeeId)}
                      </td>
                      <td className="text-slate-600 dark:text-slate-300">
                        <span className="font-medium">{req.leaveTypeName || 'Leave'}</span>
                      </td>
                      <td className="text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {req.startDate} → {req.endDate}
                      </td>
                      <td className="font-mono font-bold text-slate-900 dark:text-white">
                        {req.daysRequested} d
                      </td>
                      <td className="text-slate-500 max-w-xs truncate">
                        {req.reason || '—'}
                        {req.rejectionReason && (
                          <div className="text-2xs text-rose-500 italic mt-0.5">
                            Reason: {req.rejectionReason}
                          </div>
                        )}
                      </td>
                      <td>
                        {renderBadge(req.status)}
                      </td>
                      <td className="text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {canWrite && req.status === 'pending' && (
                            <>
                              <button
                                onClick={() => handleApprove(req)}
                                className="px-2.5 py-1 rounded bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 font-semibold hover:bg-emerald-100 text-2xs transition-colors flex items-center gap-1"
                              >
                                <Check className="w-3 h-3" /> Approve
                              </button>
                              <button
                                onClick={() => {
                                  setRejectingRequest(req);
                                  setRejectReason('');
                                }}
                                className="px-2.5 py-1 rounded bg-rose-50 dark:bg-rose-950/50 text-rose-600 font-semibold hover:bg-rose-100 text-2xs transition-colors flex items-center gap-1"
                              >
                                <Ban className="w-3 h-3" /> Reject
                              </button>
                            </>
                          )}
                          {canWrite && req.status !== 'cancelled' && req.status !== 'rejected' && (
                            <button
                              onClick={() => handleCancel(req)}
                              className="px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 text-2xs transition-colors"
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
      </ContentReveal>

      {/* New Request Modal */}
      <ModalShell
        open={showRequestModal}
        onClose={() => setShowRequestModal(false)}
        size="md"
        variant="sheet"
        titleId="leave-request-title"
      >
        <ModalHeader
          title="Submit Leave Request"
          subtitle="Request paid or unpaid absence and route it for approval"
          icon={<Calendar className="h-5 w-5" strokeWidth={1.8} />}
          onClose={() => setShowRequestModal(false)}
          titleId="leave-request-title"
        />
        <form onSubmit={handleCreateRequest} className="flex min-h-0 flex-1 flex-col">
          <ModalBody className="space-y-4 text-body">
            <div>
              <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                Employee *
              </label>
              <select
                value={newRequest.employeeId}
                onChange={e => setNewRequest({ ...newRequest, employeeId: e.target.value })}
                className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                required
              >
                {employees.map(emp => (
                  <option key={emp.id} value={emp.id}>
                    {emp.firstName} {emp.lastName} ({emp.department})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                Leave Type *
              </label>
              <select
                value={newRequest.leaveTypeId}
                onChange={e => setNewRequest({ ...newRequest, leaveTypeId: e.target.value })}
                className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                required
              >
                {types.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.accrualDays} days/yr)
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                  Start Date *
                </label>
                <input
                  type="date"
                  value={newRequest.startDate}
                  onChange={e => setNewRequest({ ...newRequest, startDate: e.target.value })}
                  className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                  required
                />
              </div>

              <div>
                <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                  End Date *
                </label>
                <input
                  type="date"
                  value={newRequest.endDate}
                  onChange={e => setNewRequest({ ...newRequest, endDate: e.target.value })}
                  className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                  required
                />
              </div>
            </div>

            <div>
              <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                Working Days Requested *
              </label>
              <input
                type="number"
                min={0.5}
                step={0.5}
                value={newRequest.daysRequested}
                onChange={e => setNewRequest({ ...newRequest, daysRequested: Number(e.target.value) })}
                className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                required
              />
            </div>

            <div>
              <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                Reason / Handover Note
              </label>
              <textarea
                rows={2}
                placeholder="Reason for absence or coverage details..."
                value={newRequest.reason}
                onChange={e => setNewRequest({ ...newRequest, reason: e.target.value })}
                className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
              />
            </div>
          </ModalBody>

          <ModalFooter
            left={<span className="modal-status">Approval is routed to the reporting line</span>}
            onCancel={() => setShowRequestModal(false)}
            submitLabel="Submit Request"
          />
        </form>
      </ModalShell>

      {/* Reject Modal */}
      <ModalShell
        open={!!rejectingRequest}
        onClose={() => setRejectingRequest(null)}
        size="sm"
        variant="sheet"
        titleId="reject-leave-title"
      >
        <ModalHeader
          title="Reject Leave Request"
          subtitle={rejectingRequest ? `Record a reason for ${rejectingRequest.employeeName}` : undefined}
          icon={<Ban className="h-5 w-5" strokeWidth={1.8} />}
          onClose={() => setRejectingRequest(null)}
          titleId="reject-leave-title"
        />
        <form onSubmit={handleConfirmReject} className="flex min-h-0 flex-1 flex-col">
          <ModalBody className="space-y-4 text-body">
            <textarea
              rows={3}
              placeholder="State the operational reason, for example conflicting leave dates…"
              value={rejectReason}
              onChange={e => setRejectReason(e.target.value)}
              className="app-input"
              required
            />
          </ModalBody>
          <ModalFooter
            left={<span className="modal-status">The employee is notified</span>}
            onCancel={() => setRejectingRequest(null)}
            submitLabel="Confirm Rejection"
            tone="rose"
          />
        </form>
      </ModalShell>

      {/* New Type Modal */}
      <ModalShell
        open={showTypeModal}
        onClose={() => setShowTypeModal(false)}
        size="sm"
        variant="sheet"
        titleId="add-leave-type-title"
      >
        <ModalHeader
          title="Add Leave Type"
          subtitle="Define an absence category with accrual and carry-forward rules"
          icon={<FileText className="h-5 w-5" strokeWidth={1.8} />}
          onClose={() => setShowTypeModal(false)}
          titleId="add-leave-type-title"
        />
        <form onSubmit={handleCreateType} className="flex min-h-0 flex-1 flex-col">
          <ModalBody className="space-y-4 text-body">
            <div>
              <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                Code *
              </label>
              <input
                type="text"
                placeholder="e.g. SICK, STUDY, MATERNITY"
                value={newType.code}
                onChange={e => setNewType({ ...newType, code: e.target.value })}
                className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white font-mono uppercase"
                required
              />
            </div>

            <div>
              <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                Name *
              </label>
              <input
                type="text"
                placeholder="e.g. Paid Sick Leave"
                value={newType.name}
                onChange={e => setNewType({ ...newType, name: e.target.value })}
                className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                required
              />
            </div>

            <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                  Accrual Days/Yr
                </label>
                <input
                  type="number"
                  min={0}
                  value={newType.accrualDays}
                  onChange={e => setNewType({ ...newType, accrualDays: Number(e.target.value) })}
                  className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-slate-600 dark:text-slate-300 font-medium mb-1">
                  Max Carry Fwd
                </label>
                <input
                  type="number"
                  min={0}
                  value={newType.maxCarryForward}
                  onChange={e => setNewType({ ...newType, maxCarryForward: Number(e.target.value) })}
                  className="w-full p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-850 text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <input
                type="checkbox"
                id="isPaidCheck"
                checked={newType.isPaid}
                onChange={e => setNewType({ ...newType, isPaid: e.target.checked })}
                className="rounded text-indigo-600"
              />
              <label htmlFor="isPaidCheck" className="text-slate-700 dark:text-slate-300">
                Fully paid absence
              </label>
            </div>
          </ModalBody>

          <ModalFooter
            left={<span className="modal-status">Available to new leave requests</span>}
            onCancel={() => setShowTypeModal(false)}
            submitLabel="Create Leave Type"
          />
        </form>
      </ModalShell>
    </div>
  );
};
