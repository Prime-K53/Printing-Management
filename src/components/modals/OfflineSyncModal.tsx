import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  Database,
  Loader2,
  Paperclip,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  listAttachmentOps,
  listConflicts,
  listOfflineRecords,
  listOutboxItems,
  OFFLINE_DB_CHANGED_EVENT,
  OfflineAttachmentOp,
  OfflineConflictRecord,
} from '../../services/offlineDb';
import {
  dismissOutboxItem,
  queueOfflineAttachment,
  queueOfflineCreate,
  resolveConflictKeepLocal,
  resolveConflictKeepServer,
  retryFailedOutboxItem,
  runFullSyncCycle,
  SyncStatusSnapshot,
} from '../../services/offlineSyncEngine';
import type { OfflineOutboxItem } from '../../services/offlineSyncCore';

interface OfflineSyncModalProps {
  open: boolean;
  onClose: () => void;
  companyId: number;
  companyName: string;
  userId: number | null;
  isOfflineSession: boolean;
  syncStatus: SyncStatusSnapshot;
}

const DOMAIN_LABELS: Array<{ key: string; label: string }> = [
  { key: 'customer', label: 'Customers' },
  { key: 'customer_contact', label: 'Contacts' },
  { key: 'vendor', label: 'Vendors' },
  { key: 'inventory_item', label: 'Inventory' },
  { key: 'invoice', label: 'Invoices' },
  { key: 'bill', label: 'Bills' },
  { key: 'delivery_note', label: 'Deliveries' },
  { key: 'employee', label: 'Employees' },
  { key: 'printing_contract', label: 'Contracts' },
  { key: 'account', label: 'Accounts' },
];

export const OfflineSyncModal: React.FC<OfflineSyncModalProps> = ({
  open,
  onClose,
  companyId,
  companyName,
  userId,
  isOfflineSession,
  syncStatus,
}) => {
  const [outbox, setOutbox] = useState<OfflineOutboxItem[]>([]);
  const [conflicts, setConflicts] = useState<OfflineConflictRecord[]>([]);
  const [attachments, setAttachments] = useState<OfflineAttachmentOp[]>([]);
  const [domainCounts, setDomainCounts] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Quick offline-first customer contact / note creation check
  const [showQuickCreate, setShowQuickCreate] = useState(false);
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custEmail, setCustEmail] = useState('');
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  const loadDetails = useCallback(async () => {
    if (!companyId) return;
    const [o, c, a] = await Promise.all([
      listOutboxItems(companyId),
      listConflicts(companyId, true, userId),
      listAttachmentOps(companyId),
    ]);
    const ownOutbox = o.filter(item => userId == null || (item.userId != null && Number(item.userId) === Number(userId)));
    const ownAttachments = a.filter(att => userId == null || (att.userId != null && Number(att.userId) === Number(userId)));
    setOutbox(ownOutbox.sort((x, y) => y.createdAt.localeCompare(x.createdAt)));
    setConflicts(c);
    setAttachments(ownAttachments);

    const counts: Record<string, number> = {};
    await Promise.all(
      DOMAIN_LABELS.map(async d => {
        const rows = await listOfflineRecords(companyId, d.key);
        counts[d.key] = rows.length;
      })
    );
    setDomainCounts(counts);
  }, [companyId, userId]);

  useEffect(() => {
    if (!open) return undefined;
    void loadDetails();
    const handler = () => void loadDetails();
    window.addEventListener(OFFLINE_DB_CHANGED_EVENT, handler);
    return () => window.removeEventListener(OFFLINE_DB_CHANGED_EVENT, handler);
  }, [open, loadDetails]);

  useEffect(() => {
    if (!open) return undefined;
    const prevFocused = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), label[for], a[href], [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      prevFocused?.focus?.();
    };
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const handleSyncNow = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const snap = await runFullSyncCycle(companyId, userId);
      setFeedback(snap.message);
      await loadDetails();
    } finally {
      setBusy(false);
    }
  };

  const handleQuickCustomerCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = custName.trim();
    if (!trimmed) return;
    setBusy(true);
    setFeedback(null);
    try {
      await queueOfflineCreate({
        companyId,
        userId,
        entityType: 'customer',
        opType: 'customer.create',
        payload: {
          name: trimmed,
          companyName: trimmed,
          phone: custPhone.trim() || undefined,
          email: custEmail.trim() || undefined,
          customerType: 'corporate',
        },
      });
      setCustName('');
      setCustPhone('');
      setCustEmail('');
      setShowQuickCreate(false);
      setFeedback('Customer saved locally on this device and queued for sync.');
      await loadDetails();
    } catch (err: any) {
      setFeedback(err?.message || 'Unable to queue customer.');
    } finally {
      setBusy(false);
    }
  };

  const handleQueueAttachment = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAttachmentNotice(null);
    try {
      await queueOfflineAttachment({
        companyId,
        userId,
        entityType: 'company_vault',
        entityId: 1,
        file,
        notes: 'Queued via offline sync center',
      });
      setAttachmentNotice(`Queued "${file.name}" (${Math.ceil(file.size / 1024)} KB) for upload.`);
      await loadDetails();
    } catch (err: any) {
      setAttachmentNotice(err?.message || 'Attachment rejected.');
    }
  };

  const stateBadge = () => {
    switch (syncStatus.state) {
      case 'syncing':
        return (
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 dark:text-brand-300">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Synchronizing your changes...
          </span>
        );
      case 'offline':
        return (
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-300">
            <CloudOff className="w-3.5 h-3.5" /> Offline — changes saved on this device
          </span>
        );
      case 'conflict':
        return (
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-300">
            <AlertTriangle className="w-3.5 h-3.5" /> {syncStatus.conflictCount} conflict(s) need review
          </span>
        );
      case 'error':
        return (
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-600 dark:text-rose-400">
            <AlertTriangle className="w-3.5 h-3.5" /> Sync error — local data preserved
          </span>
        );
      case 'pending':
        return (
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-300">
            <RefreshCw className="w-3.5 h-3.5" /> {syncStatus.pendingCount} pending change(s)
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="w-3.5 h-3.5" /> All changes synchronized
          </span>
        );
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="offline-sync-modal-title"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-700">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-brand-700 dark:text-brand-300 shrink-0" />
              <h2
                id="offline-sync-modal-title"
                className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100"
              >
                Offline & Sync Center — {companyName}
              </h2>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-3">
              {stateBadge()}
              {isOfflineSession && (
                <span className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  Offline-restored session (will re-verify on reconnect)
                </span>
              )}
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            aria-label="Close offline sync center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4 text-xs">
          {/* Action bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-800/60">
            <div className="text-slate-600 dark:text-slate-300">
              Pending: <strong className="tabular-nums">{syncStatus.pendingCount}</strong> ·
              Failed: <strong className="tabular-nums">{syncStatus.failedCount + syncStatus.deadLetterCount}</strong> ·
              Conflicts: <strong className="tabular-nums">{syncStatus.conflictCount}</strong>
              {syncStatus.lastSyncedAt && (
                <span className="ml-2 text-slate-400">
                  Last sync {new Date(syncStatus.lastSyncedAt).toLocaleTimeString()}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowQuickCreate(v => !v)}
                className="h-7 rounded border border-slate-300 bg-white px-2.5 font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
              >
                + Offline Customer
              </button>
              <label className="inline-flex h-7 cursor-pointer items-center gap-1 rounded border border-slate-300 bg-white px-2.5 font-medium text-slate-700 hover:bg-slate-100 focus-within:outline-none focus-within:ring-2 focus-within:ring-brand-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200">
                <Upload className="w-3 h-3" /> Queue File
                <input
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.doc,.docx"
                  className="sr-only"
                  onChange={handleQueueAttachment}
                />
              </label>
              <button
                type="button"
                disabled={busy || syncStatus.syncing}
                onClick={handleSyncNow}
                className="inline-flex h-7 items-center gap-1 rounded bg-brand-700 px-3 font-medium text-white hover:bg-brand-800 disabled:opacity-60"
              >
                <RefreshCw className={`w-3 h-3 ${busy || syncStatus.syncing ? 'animate-spin' : ''}`} />
                Sync Now
              </button>
            </div>
          </div>

          {feedback && (
            <div className="rounded border border-brand-200 bg-brand-50 px-3 py-2 text-brand-800 dark:border-brand-800 dark:bg-brand-900/30 dark:text-brand-200">
              {feedback}
            </div>
          )}
          {attachmentNotice && (
            <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
              {attachmentNotice}
            </div>
          )}

          {/* Quick offline customer creation form */}
          {showQuickCreate && (
            <form
              onSubmit={handleQuickCustomerCreate}
              className="grid grid-cols-1 gap-2 rounded border border-brand-200 bg-brand-50/40 p-3 sm:grid-cols-4 dark:border-brand-800 dark:bg-slate-800/70"
            >
              <input
                type="text"
                required
                placeholder="Customer / Business name"
                value={custName}
                onChange={e => setCustName(e.target.value)}
                className="h-8 rounded border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              />
              <input
                type="text"
                placeholder="Phone (optional)"
                value={custPhone}
                onChange={e => setCustPhone(e.target.value)}
                className="h-8 rounded border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              />
              <input
                type="email"
                placeholder="Email (optional)"
                value={custEmail}
                onChange={e => setCustEmail(e.target.value)}
                className="h-8 rounded border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              />
              <button
                type="submit"
                disabled={busy}
                className="h-8 rounded bg-brand-700 px-3 font-semibold text-white hover:bg-brand-800"
              >
                Save Locally
              </button>
            </form>
          )}

          {/* Offline IndexedDB counts */}
          <div>
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Cached Offline Records (Tenant #{companyId})
            </h3>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
              {DOMAIN_LABELS.map(d => (
                <div
                  key={d.key}
                  className="rounded border border-slate-200 px-2.5 py-1.5 dark:border-slate-700"
                >
                  <div className="text-[11px] text-slate-500">{d.label}</div>
                  <div className="font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {domainCounts[d.key] ?? 0}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Conflicts requiring resolution */}
          {conflicts.length > 0 && (
            <div>
              <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">
                Conflicts Needing Review ({conflicts.length})
              </h3>
              <div className="space-y-2">
                {conflicts.map(c => (
                  <div
                    key={c.conflictId}
                    className="rounded border border-amber-300 bg-amber-50/70 p-2.5 dark:border-amber-700 dark:bg-amber-950/30"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {c.entityType} #{c.entityId} — {c.reason}
                        </div>
                        <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                          Conflicting fields: {c.conflictingFields.join(', ') || 'multiple'}
                        </div>
                      </div>
                      <div className="flex shrink-0 gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            await resolveConflictKeepServer(companyId, c.conflictId, userId);
                            await loadDetails();
                          }}
                          className="rounded border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                        >
                          Keep Server
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await resolveConflictKeepLocal(companyId, c.conflictId, userId);
                            await loadDetails();
                          }}
                          className="rounded bg-brand-700 px-2 py-1 font-medium text-white hover:bg-brand-800"
                        >
                          Keep Mine
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Outbox Queue */}
          <div>
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Pending & Failed Operations ({outbox.length})
            </h3>
            {outbox.length === 0 ? (
              <div className="rounded border border-dashed border-slate-200 px-3 py-3 text-center text-slate-500 dark:border-slate-700">
                No queued offline changes.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 rounded border border-slate-200 dark:divide-slate-700 dark:border-slate-700">
                {outbox.map(op => (
                  <div key={op.clientOpId} className="flex items-center justify-between gap-2 px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-slate-900 dark:text-slate-100">
                        {op.opType} · <span className="text-slate-500">{String(op.entityId ?? op.localId ?? '')}</span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        State: <strong className="capitalize">{op.syncState.replace('_', ' ')}</strong> · Attempts: {op.attempts}
                        {op.lastError && <span className="ml-2 text-rose-600 dark:text-rose-400">{op.lastError}</span>}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {(op.syncState === 'failed' || op.syncState === 'dead_letter') && (
                        <button
                          type="button"
                          onClick={async () => {
                            await retryFailedOutboxItem(companyId, op.clientOpId, userId);
                            await loadDetails();
                          }}
                          className="rounded border border-slate-300 px-2 py-1 text-[11px] font-medium hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-800"
                        >
                          Retry
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          await dismissOutboxItem(companyId, op.clientOpId);
                          await loadDetails();
                        }}
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                        title="Discard queued operation"
                        aria-label={`Discard queued operation ${op.opType}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Queued Attachments */}
          {attachments.length > 0 && (
            <div>
              <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Queued Attachments ({attachments.length})
              </h3>
              <div className="divide-y divide-slate-200 rounded border border-slate-200 dark:divide-slate-700 dark:border-slate-700">
                {attachments.map(att => (
                  <div key={att.attachmentOpId} className="flex items-center justify-between gap-2 px-3 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Paperclip className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                      <div className="min-w-0">
                        <div className="truncate font-medium text-slate-900 dark:text-slate-100">
                          {att.fileName}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {Math.ceil(att.sizeBytes / 1024)} KB · {att.syncState}
                          {att.lastError && <span className="ml-2 text-rose-600">{att.lastError}</span>}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
