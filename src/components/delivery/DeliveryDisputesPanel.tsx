import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  History,
  Plus,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { deliveryApi } from '../../services/v2Api';
import { useAuth } from '../../context/AuthContext';
import { useAccounting } from '../../context/AccountingContext';
import {
  Button,
  EmptyState,
  InlineAlert,
  LoadingState,
  ModalBody,
  ModalHeader,
  ModalShell,
  StatusBadge,
} from '../common/ui';

export interface DeliveryDisputeItem {
  id: number;
  deliveryNoteId: number;
  deliveryNumber?: string | null;
  deliveryStatus?: string | null;
  dispatchDate?: string | null;
  customerId?: number | null;
  customerName?: string | null;
  branchId?: number | null;
  deliveryNoteLineId?: number | null;
  disputeType: 'short_delivery' | 'damaged' | 'wrong_item' | 'rejected' | 'late_delivery' | 'other';
  affectedQty: number | string;
  reason: string;
  evidenceNote?: string | null;
  status: 'open' | 'investigating' | 'resolved' | 'rejected';
  resolutionNote?: string | null;
  reportedBy?: number | null;
  reportedByName?: string | null;
  resolvedBy?: number | null;
  resolvedByName?: string | null;
  resolvedAt?: string | null;
  createdAt: string;
  updatedAt?: string;
}

interface DeliveryNoteSummary {
  id: number;
  deliveryNumber: string;
  customerId?: number | null;
  customerName?: string | null;
  branchId?: number | null;
  status?: string;
  dispatchDate?: string;
  lines?: Array<{ id?: number; description: string; quantityDispatched: number }>;
}

const DISPUTE_TYPE_LABELS: Record<DeliveryDisputeItem['disputeType'], string> = {
  short_delivery: 'Short Delivery',
  damaged: 'Damaged Goods',
  wrong_item: 'Wrong Item',
  rejected: 'Rejected by Customer',
  late_delivery: 'Late Delivery',
  other: 'Other',
};

const ALLOWED_TRANSITIONS: Record<
  DeliveryDisputeItem['status'],
  Array<DeliveryDisputeItem['status']>
> = {
  open: ['investigating', 'resolved', 'rejected'],
  investigating: ['resolved', 'rejected'],
  resolved: [],
  rejected: [],
};

function statusTone(status: DeliveryDisputeItem['status']): 'warning' | 'info' | 'success' | 'danger' {
  switch (status) {
    case 'open':
      return 'warning';
    case 'investigating':
      return 'info';
    case 'resolved':
      return 'success';
    case 'rejected':
      return 'danger';
  }
}

function fmtDateTime(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function humanizeAction(action: string): string {
  return action
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, c => c.toUpperCase());
}

export interface DeliveryDisputesPanelProps {
  /** When provided, scopes the panel to a single delivery note (embedded workspace mode). */
  deliveryNoteId?: number;
  /** Accessible delivery notes from the active company. */
  deliveryNotes?: DeliveryNoteSummary[];
  /** Lines for the scoped note (used in embedded mode when creating a dispute). */
  scopedNoteLines?: Array<{ id?: number; description: string; quantityDispatched: number }>;
  /** Callback to navigate to the related delivery note workspace. */
  onOpenDeliveryNote?: (deliveryNoteId: number) => void;
  /** Optional callback invoked after a dispute is created/updated (e.g. to refresh parent badge counts). */
  onChanged?: (openCount: number) => void;
  compact?: boolean;
}

export const DeliveryDisputesPanel: React.FC<DeliveryDisputesPanelProps> = ({
  deliveryNoteId,
  deliveryNotes = [],
  scopedNoteLines = [],
  onOpenDeliveryNote,
  onChanged,
  compact = false,
}) => {
  const { hasPermission } = useAuth();
  const { customers, triggerShortcutNotice } = useAccounting();
  const canWrite = hasPermission('delivery:write');

  const [disputes, setDisputes] = useState<DeliveryDisputeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters (standalone mode)
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [customerFilter, setCustomerFilter] = useState<string>('');
  const [branchFilter, setBranchFilter] = useState<string>('');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');

  // Create dispute modal
  const [createOpen, setCreateOpen] = useState(false);
  const [formNoteId, setFormNoteId] = useState<string>(deliveryNoteId ? String(deliveryNoteId) : '');
  const [formLineId, setFormLineId] = useState<string>('');
  const [formType, setFormType] = useState<DeliveryDisputeItem['disputeType']>('short_delivery');
  const [formQty, setFormQty] = useState<string>('0');
  const [formReason, setFormReason] = useState<string>('');
  const [formEvidence, setFormEvidence] = useState<string>('');
  const [createSaving, setCreateSaving] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Update / transition modal
  const [activeDispute, setActiveDispute] = useState<DeliveryDisputeItem | null>(null);
  const [nextStatus, setNextStatus] = useState<DeliveryDisputeItem['status']>('investigating');
  const [resolutionNote, setResolutionNote] = useState('');
  const [editEvidenceNote, setEditEvidenceNote] = useState('');
  const [updateSaving, setUpdateSaving] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);

  // History modal
  const [historyDispute, setHistoryDispute] = useState<DeliveryDisputeItem | null>(null);
  const [historyRows, setHistoryRows] = useState<any[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const loadDisputes = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await deliveryApi.disputes({
        deliveryNoteId,
        status: !deliveryNoteId ? statusFilter : undefined,
        customerId: !deliveryNoteId && customerFilter ? Number(customerFilter) : undefined,
        branchId: !deliveryNoteId && branchFilter ? Number(branchFilter) : undefined,
        startDate: !deliveryNoteId && startDate ? startDate : undefined,
        endDate: !deliveryNoteId && endDate ? endDate : undefined,
      });
      const list = (res.disputes ?? []) as DeliveryDisputeItem[];
      setDisputes(list);
      if (onChanged) {
        const openCount = list.filter(d => d.status === 'open' || d.status === 'investigating').length;
        onChanged(openCount);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load delivery disputes.');
    } finally {
      setLoading(false);
    }
  }, [deliveryNoteId, statusFilter, customerFilter, branchFilter, startDate, endDate, onChanged]);

  useEffect(() => {
    void loadDisputes();
  }, [loadDisputes]);

  const branchOptions = useMemo(() => {
    const ids = new Set<number>();
    for (const n of deliveryNotes) {
      if (n.branchId != null && Number(n.branchId) > 0) ids.add(Number(n.branchId));
    }
    for (const d of disputes) {
      if (d.branchId != null && Number(d.branchId) > 0) ids.add(Number(d.branchId));
    }
    return Array.from(ids).sort((a, b) => a - b);
  }, [deliveryNotes, disputes]);

  const customerOptions = useMemo(() => {
    const byId = new Map<number, string>();
    for (const c of customers as Array<{ id?: number | string; name?: string }>) {
      const id = Number(c.id);
      if (Number.isInteger(id) && id > 0 && c.name) byId.set(id, c.name);
    }
    for (const n of deliveryNotes) {
      if (n.customerId && n.customerName) byId.set(Number(n.customerId), String(n.customerName));
    }
    for (const d of disputes) {
      if (d.customerId && d.customerName) byId.set(Number(d.customerId), String(d.customerName));
    }
    return Array.from(byId.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [customers, deliveryNotes, disputes]);

  const selectedNoteLines = useMemo(() => {
    if (deliveryNoteId) return scopedNoteLines;
    const match = deliveryNotes.find(n => String(n.id) === formNoteId);
    return match?.lines ?? [];
  }, [deliveryNoteId, scopedNoteLines, deliveryNotes, formNoteId]);

  const openCreateModal = () => {
    setFormNoteId(deliveryNoteId ? String(deliveryNoteId) : deliveryNotes[0] ? String(deliveryNotes[0].id) : '');
    setFormLineId('');
    setFormType('short_delivery');
    setFormQty('0');
    setFormReason('');
    setFormEvidence('');
    setCreateError(null);
    setCreateOpen(true);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetNoteId = deliveryNoteId ?? Number(formNoteId);
    if (!Number.isInteger(targetNoteId) || targetNoteId <= 0) {
      setCreateError('Please select an accessible delivery note.');
      return;
    }
    if (!formReason.trim()) {
      setCreateError('Please describe the dispute reason.');
      return;
    }
    const qty = Number(formQty);
    if (!Number.isFinite(qty) || qty < 0) {
      setCreateError('Affected quantity must be zero or greater.');
      return;
    }
    setCreateSaving(true);
    setCreateError(null);
    try {
      await deliveryApi.createDispute(targetNoteId, {
        deliveryNoteLineId: formLineId ? Number(formLineId) : null,
        disputeType: formType,
        affectedQty: qty,
        reason: formReason.trim(),
        evidenceNote: formEvidence.trim() || null,
      });
      setCreateOpen(false);
      triggerShortcutNotice('Delivery dispute recorded.');
      await loadDisputes();
    } catch (err: any) {
      setCreateError(err?.message || 'Failed to record delivery dispute.');
    } finally {
      setCreateSaving(false);
    }
  };

  const openUpdateModal = (dispute: DeliveryDisputeItem) => {
    const allowed = ALLOWED_TRANSITIONS[dispute.status];
    setActiveDispute(dispute);
    setNextStatus(allowed[0] ?? dispute.status);
    setResolutionNote(dispute.resolutionNote || '');
    setEditEvidenceNote(dispute.evidenceNote || '');
    setUpdateError(null);
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDispute) return;
    if ((nextStatus === 'resolved' || nextStatus === 'rejected') && !resolutionNote.trim()) {
      setUpdateError('A resolution note is required when resolving or rejecting a dispute.');
      return;
    }
    setUpdateSaving(true);
    setUpdateError(null);
    try {
      await deliveryApi.updateDispute(activeDispute.id, {
        status: nextStatus,
        resolutionNote: resolutionNote.trim() || null,
        evidenceNote: editEvidenceNote.trim() || null,
      });
      setActiveDispute(null);
      triggerShortcutNotice(`Dispute #${activeDispute.id} updated to ${nextStatus}.`);
      await loadDisputes();
    } catch (err: any) {
      setUpdateError(err?.message || 'Failed to update dispute status.');
    } finally {
      setUpdateSaving(false);
    }
  };

  const openHistoryModal = async (dispute: DeliveryDisputeItem) => {
    setHistoryDispute(dispute);
    setHistoryRows([]);
    setHistoryError(null);
    setHistoryLoading(true);
    try {
      const res = await deliveryApi.disputeHistory(dispute.id);
      setHistoryRows(res.history ?? []);
    } catch (err: any) {
      setHistoryError(err?.message || 'Failed to load dispute history.');
    } finally {
      setHistoryLoading(false);
    }
  };

  const openCount = useMemo(
    () => disputes.filter(d => d.status === 'open').length,
    [disputes]
  );
  const investigatingCount = useMemo(
    () => disputes.filter(d => d.status === 'investigating').length,
    [disputes]
  );

  return (
    <div className={compact ? 'space-y-4' : 'space-y-4'}>
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            {disputes.length} dispute{disputes.length === 1 ? '' : 's'}
            {openCount > 0 && (
              <span className="ml-2 text-amber-600 dark:text-amber-400">· {openCount} open</span>
            )}
            {investigatingCount > 0 && (
              <span className="ml-2 text-blue-600 dark:text-blue-400">· {investigatingCount} investigating</span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => void loadDisputes()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          {canWrite && (
            <Button
              size="sm"
              variant="primary"
              onClick={openCreateModal}
              disabled={!deliveryNoteId && deliveryNotes.length === 0}
            >
              <Plus className="h-3.5 w-3.5" />
              Record Dispute
            </Button>
          )}
        </div>
      </div>

      {/* Filters (standalone mode) */}
      {!deliveryNoteId && (
        <div className="surface p-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              Status
            </label>
            <select
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
            >
              <option value="all">All statuses</option>
              <option value="open">Open</option>
              <option value="investigating">Investigating</option>
              <option value="resolved">Resolved</option>
              <option value="rejected">Rejected</option>
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              Customer
            </label>
            <select
              value={customerFilter}
              onChange={e => setCustomerFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
            >
              <option value="">All customers</option>
              {customerOptions.map(c => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              Branch
            </label>
            <select
              value={branchFilter}
              onChange={e => setBranchFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
            >
              <option value="">All branches</option>
              {branchOptions.map(id => (
                <option key={id} value={String(id)}>
                  Branch #{id}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              Reported From
            </label>
            <input
              type="date"
              value={startDate}
              onChange={e => setStartDate(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              Reported To
            </label>
            <input
              type="date"
              value={endDate}
              onChange={e => setEndDate(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
            />
          </div>
        </div>
      )}

      {error && <InlineAlert tone="error">{error}</InlineAlert>}

      {loading && disputes.length === 0 ? (
        <LoadingState label="Loading delivery disputes…" />
      ) : disputes.length === 0 ? (
        <EmptyState
          icon={<ShieldAlert className="h-6 w-6" />}
          title="No delivery disputes recorded"
          description={
            deliveryNoteId
              ? 'No shortages, damage, quality issues, or missing-POD disputes are logged against this delivery note.'
              : 'No disputes match the active filters.'
          }
        />
      ) : (
        <div className="surface overflow-hidden">
          <div className="overflow-x-auto">
            <table className="data-table data-table-compact">
              <thead>
                <tr>
                  <th>Dispute</th>
                  {!deliveryNoteId && <th>Delivery Note / Customer</th>}
                  <th>Type</th>
                  <th className="text-right">Affected Qty</th>
                  <th>Reason &amp; Evidence</th>
                  <th>Status</th>
                  <th>Responsible Users</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {disputes.map(d => {
                  const allowedNext = ALLOWED_TRANSITIONS[d.status];
                  return (
                    <tr key={d.id}>
                      <td className="align-top whitespace-nowrap">
                        <div className="font-mono text-xs font-bold text-slate-900 dark:text-slate-100">
                          DSP-{d.id}
                        </div>
                        <div className="text-[11px] text-slate-500">{fmtDateTime(d.createdAt)}</div>
                      </td>
                      {!deliveryNoteId && (
                        <td className="align-top">
                          <div className="flex items-center gap-1.5">
                            {onOpenDeliveryNote ? (
                              <button
                                type="button"
                                onClick={() => onOpenDeliveryNote(d.deliveryNoteId)}
                                className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-blue-600 hover:underline dark:text-blue-400"
                              >
                                {d.deliveryNumber || `DN #${d.deliveryNoteId}`}
                                <ExternalLink className="h-3 w-3" />
                              </button>
                            ) : (
                              <span className="font-mono text-xs font-semibold">
                                {d.deliveryNumber || `DN #${d.deliveryNoteId}`}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-600 dark:text-slate-400">
                            {d.customerName || '—'}
                            {d.branchId ? ` · Branch #${d.branchId}` : ''}
                          </div>
                        </td>
                      )}
                      <td className="align-top whitespace-nowrap">
                        <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
                          {DISPUTE_TYPE_LABELS[d.disputeType] || d.disputeType}
                        </span>
                      </td>
                      <td className="align-top text-right font-mono text-xs">
                        {Number(d.affectedQty || 0).toLocaleString()}
                      </td>
                      <td className="align-top max-w-xs">
                        <div className="text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                          {d.reason}
                        </div>
                        {d.evidenceNote && (
                          <div className="mt-1 rounded bg-slate-50 dark:bg-slate-800/70 px-2 py-1 text-[11px] text-slate-600 dark:text-slate-300">
                            <span className="font-semibold">Evidence: </span>
                            {d.evidenceNote}
                          </div>
                        )}
                        {d.resolutionNote && (
                          <div className="mt-1 rounded bg-emerald-50 dark:bg-emerald-950/30 px-2 py-1 text-[11px] text-emerald-800 dark:text-emerald-200">
                            <span className="font-semibold">Resolution: </span>
                            {d.resolutionNote}
                          </div>
                        )}
                      </td>
                      <td className="align-top whitespace-nowrap">
                        <StatusBadge tone={statusTone(d.status)} showIcon>
                          {d.status.charAt(0).toUpperCase() + d.status.slice(1)}
                        </StatusBadge>
                      </td>
                      <td className="align-top text-[11px] text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        <div>
                          <span className="font-semibold text-slate-700 dark:text-slate-300">Reported: </span>
                          {d.reportedByName || (d.reportedBy ? `User #${d.reportedBy}` : '—')}
                        </div>
                        {(d.resolvedByName || d.resolvedAt) && (
                          <div className="mt-0.5">
                            <span className="font-semibold text-slate-700 dark:text-slate-300">Updated: </span>
                            {d.resolvedByName || (d.resolvedBy ? `User #${d.resolvedBy}` : '—')}
                            {d.resolvedAt ? ` (${fmtDateTime(d.resolvedAt)})` : ''}
                          </div>
                        )}
                      </td>
                      <td className="align-top text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void openHistoryModal(d)}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                            title="View dispute history"
                          >
                            <History className="h-3 w-3" />
                            History
                          </button>
                          {canWrite && allowedNext.length > 0 && (
                            <button
                              type="button"
                              onClick={() => openUpdateModal(d)}
                              className="inline-flex items-center gap-1 rounded bg-blue-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-blue-500"
                            >
                              Update
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create Dispute Modal */}
      {createOpen && (
        <ModalShell open size="md" titleId="create-dispute-modal-title" onClose={() => setCreateOpen(false)}>
          <ModalHeader
            titleId="create-dispute-modal-title"
            title="Record Delivery Dispute"
            subtitle="Log a shortage, damage, wrong item, quality issue, or missing-POD dispute against an accessible delivery note."
            icon={<AlertTriangle className="h-5 w-5" />}
            tone="amber"
            onClose={() => setCreateOpen(false)}
          />
          <form onSubmit={handleCreate}>
            <ModalBody className="space-y-4">
              {createError && <InlineAlert tone="error">{createError}</InlineAlert>}

              {!deliveryNoteId && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Delivery Note <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={formNoteId}
                    onChange={e => {
                      setFormNoteId(e.target.value);
                      setFormLineId('');
                    }}
                    required
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                  >
                    <option value="">Select delivery note…</option>
                    {deliveryNotes.map(n => (
                      <option key={n.id} value={String(n.id)}>
                        {n.deliveryNumber} — {n.customerName || 'Customer'} ({n.status || 'prepared'})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {selectedNoteLines.length > 0 && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Affected Line Item (optional)
                  </label>
                  <select
                    value={formLineId}
                    onChange={e => setFormLineId(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                  >
                    <option value="">Entire delivery note</option>
                    {selectedNoteLines.map((line, idx) => (
                      <option key={line.id ?? idx} value={line.id != null ? String(line.id) : ''}>
                        {line.description} (Qty: {line.quantityDispatched})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Dispute Type <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={formType}
                    onChange={e => setFormType(e.target.value as DeliveryDisputeItem['disputeType'])}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                  >
                    {Object.entries(DISPUTE_TYPE_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Affected Quantity
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={formQty}
                    onChange={e => setFormQty(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Dispute Reason <span className="text-red-500">*</span>
                </label>
                <textarea
                  rows={3}
                  required
                  value={formReason}
                  onChange={e => setFormReason(e.target.value)}
                  placeholder="Describe the discrepancy reported by the customer or receiving clerk…"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Supporting Evidence / Reference
                </label>
                <textarea
                  rows={2}
                  value={formEvidence}
                  onChange={e => setFormEvidence(e.target.value)}
                  placeholder="Signed exception note, photo ref, driver call log, waybill remark…"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                />
              </div>
            </ModalBody>
            <footer className="flex items-center justify-end gap-2 border-t border-slate-200 dark:border-slate-800 px-5 py-3">
              <Button type="button" variant="secondary" size="sm" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={createSaving}>
                {createSaving ? 'Recording…' : 'Record Dispute'}
              </Button>
            </footer>
          </form>
        </ModalShell>
      )}

      {/* Update Dispute Status Modal */}
      {activeDispute && (
        <ModalShell open size="md" titleId="update-dispute-modal-title" onClose={() => setActiveDispute(null)}>
          <ModalHeader
            titleId="update-dispute-modal-title"
            title={`Update Dispute DSP-${activeDispute.id}`}
            subtitle={`${activeDispute.deliveryNumber || `DN #${activeDispute.deliveryNoteId}`} · Current status: ${activeDispute.status}`}
            onClose={() => setActiveDispute(null)}
          />
          <form onSubmit={handleUpdate}>
            <ModalBody className="space-y-4">
              {updateError && <InlineAlert tone="error">{updateError}</InlineAlert>}

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Transition To <span className="text-red-500">*</span>
                </label>
                <select
                  value={nextStatus}
                  onChange={e => setNextStatus(e.target.value as DeliveryDisputeItem['status'])}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                >
                  {ALLOWED_TRANSITIONS[activeDispute.status].map(st => (
                    <option key={st} value={st}>
                      {st.charAt(0).toUpperCase() + st.slice(1)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Supporting Evidence Note
                </label>
                <textarea
                  rows={2}
                  value={editEvidenceNote}
                  onChange={e => setEditEvidenceNote(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Resolution Note{' '}
                  {(nextStatus === 'resolved' || nextStatus === 'rejected') && (
                    <span className="text-red-500">*</span>
                  )}
                </label>
                <textarea
                  rows={3}
                  value={resolutionNote}
                  onChange={e => setResolutionNote(e.target.value)}
                  required={nextStatus === 'resolved' || nextStatus === 'rejected'}
                  placeholder="Explain the investigation findings, credit/replacement decision, or rejection reason…"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                />
              </div>
            </ModalBody>
            <footer className="flex items-center justify-end gap-2 border-t border-slate-200 dark:border-slate-800 px-5 py-3">
              <Button type="button" variant="secondary" size="sm" onClick={() => setActiveDispute(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={updateSaving}>
                {updateSaving ? 'Saving…' : 'Save Transition'}
              </Button>
            </footer>
          </form>
        </ModalShell>
      )}

      {/* Dispute Audit History Modal */}
      {historyDispute && (
        <ModalShell open size="md" titleId="dispute-history-modal-title" onClose={() => setHistoryDispute(null)}>
          <ModalHeader
            titleId="dispute-history-modal-title"
            title={`Dispute History — DSP-${historyDispute.id}`}
            subtitle={`${historyDispute.deliveryNumber || `DN #${historyDispute.deliveryNoteId}`} · Immutable audit trail`}
            icon={<History className="h-5 w-5" />}
            tone="slate"
            onClose={() => setHistoryDispute(null)}
          />
          <ModalBody className="space-y-3">
            {historyError && <InlineAlert tone="error">{historyError}</InlineAlert>}
            {historyLoading ? (
              <LoadingState label="Loading dispute audit history…" />
            ) : historyRows.length === 0 ? (
              <div className="text-xs text-slate-500 py-4 text-center">
                No audit log events recorded for this dispute.
              </div>
            ) : (
              <ol className="divide-y divide-slate-100 dark:divide-slate-800">
                {historyRows.map(h => (
                  <li key={h.id} className="py-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {humanizeAction(String(h.action || 'UPDATED'))}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {fmtDateTime(h.createdAt)}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                      By {h.actorUsername || (h.actorUserId ? `User #${h.actorUserId}` : 'System')}
                    </div>
                    {h.newValues && (
                      <div className="mt-1 rounded bg-slate-50 dark:bg-slate-800/70 px-2 py-1 text-[11px] text-slate-700 dark:text-slate-300 space-y-0.5">
                        {h.newValues.status && (
                          <div>
                            <span className="font-semibold">Status: </span>
                            {h.oldValues?.status ? `${h.oldValues.status} → ` : ''}
                            {String(h.newValues.status)}
                          </div>
                        )}
                        {h.newValues.reason && (
                          <div>
                            <span className="font-semibold">Reason: </span>
                            {String(h.newValues.reason)}
                          </div>
                        )}
                        {h.newValues.evidenceNote && (
                          <div>
                            <span className="font-semibold">Evidence: </span>
                            {String(h.newValues.evidenceNote)}
                          </div>
                        )}
                        {h.newValues.resolutionNote && (
                          <div>
                            <span className="font-semibold">Resolution: </span>
                            {String(h.newValues.resolutionNote)}
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </ModalBody>
          <footer className="flex items-center justify-end border-t border-slate-200 dark:border-slate-800 px-5 py-3">
            <Button type="button" variant="secondary" size="sm" onClick={() => setHistoryDispute(null)}>
              Close
            </Button>
          </footer>
        </ModalShell>
      )}
    </div>
  );
};

export default DeliveryDisputesPanel;
