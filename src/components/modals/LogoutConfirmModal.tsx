import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Loader2, RefreshCw, ShieldAlert, X } from 'lucide-react';
import type { PendingLogoutSummary } from '../../services/offlineSyncEngine';

interface LogoutConfirmModalProps {
  open: boolean;
  summary: PendingLogoutSummary;
  syncing: boolean;
  errorMessage: string | null;
  onCancel: () => void;
  onSyncAndLogout: () => Promise<void>;
  onDiscardAndLogout: () => Promise<void>;
}

/**
 * Prevents accidental data loss when signing out with unsynchronized offline
 * records, queued attachments, delivery updates, or unresolved conflicts.
 */
export const LogoutConfirmModal: React.FC<LogoutConfirmModalProps> = ({
  open,
  summary,
  syncing,
  errorMessage,
  onCancel,
  onSyncAndLogout,
  onDiscardAndLogout,
}) => {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const syncBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) {
      setConfirmDiscard(false);
      return undefined;
    }
    const prevFocused = document.activeElement as HTMLElement | null;
    syncBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !syncing) {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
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
  }, [open, syncing, onCancel]);

  if (!open || typeof document === 'undefined') return null;

  const totalRecords =
    summary.pendingRecords + summary.failedRecords + summary.deadLetterRecords + summary.pendingDeliveries;

  return createPortal(
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="logout-guard-title"
      onClick={() => {
        if (!syncing) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        className="w-full max-w-md rounded-lg border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-700">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <h2 id="logout-guard-title" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Unsynchronized Offline Changes
            </h2>
          </div>
          <button
            type="button"
            disabled={syncing}
            onClick={onCancel}
            className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-50 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            aria-label="Cancel sign out"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 px-4 py-3 text-xs text-slate-700 dark:text-slate-200">
          <p>
            You have unsynchronized business data saved on this device. Signing out without syncing
            could permanently discard it.
          </p>

          <div className="grid grid-cols-2 gap-2 rounded border border-amber-200 bg-amber-50 p-2.5 dark:border-amber-800/60 dark:bg-amber-950/30">
            <div>
              <div className="text-[10px] font-medium uppercase tracking-wide text-amber-700 dark:text-amber-300">
                Pending Records
              </div>
              <div className="text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {totalRecords}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-medium uppercase tracking-wide text-amber-700 dark:text-amber-300">
                Queued Attachments
              </div>
              <div className="text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {summary.pendingAttachments}
              </div>
            </div>
            {summary.conflicts > 0 && (
              <div className="col-span-2 flex items-center gap-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-200">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                {summary.conflicts} conflict{summary.conflicts === 1 ? '' : 's'} need review in the Sync Center.
              </div>
            )}
          </div>

          {errorMessage && (
            <div className="rounded border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] font-medium text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
              {errorMessage}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={syncing}
              onClick={onCancel}
              className="rounded border border-slate-300 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Stay Signed In
            </button>
            <button
              ref={syncBtnRef}
              type="button"
              disabled={syncing}
              onClick={() => void onSyncAndLogout()}
              className="inline-flex items-center gap-1.5 rounded bg-brand-700 px-3 py-1.5 font-semibold text-white hover:bg-brand-800 disabled:opacity-50"
            >
              {syncing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Syncing…
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5" />
                  Sync Now &amp; Sign Out
                </>
              )}
            </button>
          </div>

          <div className="border-t border-slate-200 pt-2.5 dark:border-slate-700">
            <label className="flex cursor-pointer items-start gap-2 text-[11px] text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={confirmDiscard}
                disabled={syncing}
                onChange={e => setConfirmDiscard(e.target.checked)}
                className="mt-0.5 accent-rose-600"
              />
              <span>
                I understand that discarding will permanently delete my {summary.totalPending}{' '}
                unsynchronized item{summary.totalPending === 1 ? '' : 's'} from this device.
              </span>
            </label>
            <div className="mt-2 flex justify-end">
              <button
                type="button"
                disabled={!confirmDiscard || syncing}
                onClick={() => void onDiscardAndLogout()}
                className="rounded border border-rose-300 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/40"
              >
                Permanently Discard &amp; Sign Out
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
