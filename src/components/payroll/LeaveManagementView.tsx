import React, { useCallback, useEffect, useState } from 'react';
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
import { PageHeader } from '../common/ui';
import { leaveApi } from '../../services/v2Api';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { appDialog, StatusBadge } from '../../design-system';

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
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('payroll:write');

  const [types, setTypes] = useState<LeaveType[]>([]);
  const [requests, setRequests] = useState<LeaveRequest[]>([]);
  const [loading, setLoading] = useState(true);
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
    setLoading(true);
    try {
      const [tRes, rRes] = await Promise.all([
        leaveApi.types(),
        leaveApi.requests(),
      ]);
      const fetchedTypes = tRes.leaveTypes || [];
      setTypes(fetchedTypes);
      setRequests(rRes.requests || []);
      if (!newRequest.leaveTypeId && fetchedTypes.length > 0) {
        setNewRequest(prev => ({ ...prev, leaveTypeId: String(fetchedTypes[0].id) }));
      }
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to load leave records', 'error');
    } finally {
      setLoading(false);
    }
  }, [triggerShortcutNotice, newRequest.leaveTypeId]);

  useEffect(() => {
    loadData();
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
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <PageHeader
          title="Leave & Absence Management"
          subtitle="Track annual leave, sick days, compassionate leave and statutory entitlements."
          icon={<Calendar className="h-5 w-5" />}
        />

        <div className="flex items-center gap-2">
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
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs font-medium w-fit">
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

      {/* Requests Table */}
      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase tracking-wider font-bold text-2xs border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3">Employee</th>
                <th className="px-4 py-3">Leave Type</th>
                <th className="px-4 py-3">Dates</th>
                <th className="px-4 py-3">Days</th>
                <th className="px-4 py-3">Reason</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredRequests.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                    No leave requests found matching current filter.
                  </td>
                </tr>
              ) : (
                filteredRequests.map(req => (
                  <tr key={req.id} className="hover:bg-slate-50 dark:hover:bg-slate-850/50 transition-colors">
                    <td className="px-4 py-3 font-semibold text-slate-900 dark:text-slate-100">
                      {req.employeeName || getEmpName(req.employeeId)}
                    </td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                      <span className="font-medium">{req.leaveTypeName || 'Leave'}</span>
                    </td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {req.startDate} → {req.endDate}
                    </td>
                    <td className="px-4 py-3 font-mono font-bold text-slate-900 dark:text-white">
                      {req.daysRequested} d
                    </td>
                    <td className="px-4 py-3 text-slate-500 max-w-xs truncate">
                      {req.reason || '—'}
                      {req.rejectionReason && (
                        <div className="text-2xs text-rose-500 italic mt-0.5">
                          Reason: {req.rejectionReason}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {renderBadge(req.status)}
                    </td>
                    <td className="px-4 py-3 text-right">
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

      {/* New Request Modal */}
      {showRequestModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-label="Leave request" className="modal-themed flex max-h-[92vh] w-full max-w-md flex-col overflow-hidden rounded-[18px] border border-slate-200 bg-white shadow-[0_30px_80px_rgba(8,40,38,0.28)] dark:border-white/10 dark:bg-slate-900">
            <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-[22px] py-4 dark:border-white/10">
              <div className="flex min-w-0 items-start gap-3">
                <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
                  <Calendar className="h-5 w-5" strokeWidth={1.8} />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[22px] leading-tight tracking-[0.2px]">Submit Leave Request</h2>
                  <p className="mt-0.5 text-caption leading-relaxed opacity-80">
                    Request paid or unpaid absence and route it for approval
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowRequestModal(false)}
                aria-label="Close"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] text-white transition-colors"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleCreateRequest} className="space-y-4 p-5 text-body">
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

              <div className="grid grid-cols-2 gap-3">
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

              <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-white/10">
                <span className="modal-status">Approval is routed to the reporting line</span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setShowRequestModal(false)}
                    className="btn btn-secondary modal-btn-secondary"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn modal-btn-primary"
                  >
                    Submit Request
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Modal */}
      {rejectingRequest && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-label="Leave dialog" className="modal-themed flex max-h-[92vh] w-full max-w-sm flex-col overflow-hidden rounded-[18px] border border-slate-200 bg-white shadow-[0_30px_80px_rgba(8,40,38,0.28)] dark:border-white/10 dark:bg-slate-900">
            <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-[22px] py-4 dark:border-white/10">
              <div className="flex min-w-0 items-start gap-3">
                <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
                  <Ban className="h-5 w-5" strokeWidth={1.8} />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[22px] leading-tight tracking-[0.2px]">Reject Leave Request</h2>
                  <p className="mt-0.5 text-caption leading-relaxed opacity-80">
                    Record a reason for {rejectingRequest.employeeName}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRejectingRequest(null)}
                aria-label="Close"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] text-white transition-colors"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleConfirmReject} className="space-y-4 p-5 text-body">
              <textarea
                rows={3}
                placeholder="State the operational reason, for example conflicting leave dates…"
                value={rejectReason}
                onChange={e => setRejectReason(e.target.value)}
                className="app-input"
                required
              />

              <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-white/10">
                <span className="modal-status">The employee is notified</span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setRejectingRequest(null)}
                    className="btn btn-secondary modal-btn-secondary"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn modal-btn-danger"
                  >
                    Confirm Rejection
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* New Type Modal */}
      {showTypeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-label="Leave dialog" className="modal-themed flex max-h-[92vh] w-full max-w-sm flex-col overflow-hidden rounded-[18px] border border-slate-200 bg-white shadow-[0_30px_80px_rgba(8,40,38,0.28)] dark:border-white/10 dark:bg-slate-900">
            <div className="modal-head flex items-start justify-between gap-3 border-b border-slate-200 px-[22px] py-4 dark:border-white/10">
              <div className="flex min-w-0 items-start gap-3">
                <span className="head-icon grid h-10 w-10 shrink-0 place-items-center rounded-[11px] border border-white/25 bg-white/15 text-white">
                  <FileText className="h-5 w-5" strokeWidth={1.8} />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[22px] leading-tight tracking-[0.2px]">Add Leave Type</h2>
                  <p className="mt-0.5 text-caption leading-relaxed opacity-80">
                    Define an absence category with accrual and carry-forward rules
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowTypeModal(false)}
                aria-label="Close"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] text-white transition-colors"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleCreateType} className="space-y-4 p-5 text-body">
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

              <div className="grid grid-cols-2 gap-3">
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

              <div className="modal-foot flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 dark:border-white/10">
                <span className="modal-status">Available to new leave requests</span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setShowTypeModal(false)}
                    className="btn btn-secondary modal-btn-secondary"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn modal-btn-primary"
                  >
                    Create Leave Type
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
