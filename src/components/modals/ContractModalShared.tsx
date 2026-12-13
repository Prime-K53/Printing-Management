import React, { useRef } from 'react';
import { ModalHeader, ModalShell } from '../common/ui';


export const ModalFrame: React.FC<{
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: string;
}> = ({ title, subtitle, icon, onClose, children, footer, width = 'max-w-lg' }) => {
  const titleId = React.useId();
  const size =
    width === 'max-w-4xl' ? '4xl' : width === 'max-w-3xl' ? '3xl' : width === 'max-w-2xl' ? '2xl' : width === 'max-w-md' ? 'md' : 'lg';
  return (
    <ModalShell open onClose={onClose} size={size} titleId={titleId}>
      <ModalHeader title={title} subtitle={subtitle} icon={icon} onClose={onClose} titleId={titleId} />
      <div className="min-h-0 flex-1 overflow-y-auto p-5 text-body">{children}</div>
      {footer && (
        <div className="modal-foot flex flex-wrap items-center justify-end gap-3 border-t border-hairline px-[22px] py-3.5 dark:border-white/10">
          {footer}
        </div>
      )}
    </ModalShell>
  );
};

export const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => {
  const autoId = React.useId();
  const child = React.Children.only(children) as React.ReactElement<{ id?: string }> | null;
  const controlId = child?.props?.id || autoId;
  const control = child ? React.cloneElement(child, { id: controlId } as { id?: string }) : children;
  return (
    <div className="space-y-1">
      <label htmlFor={controlId} className="app-label">
        {label}
      </label>
      {control}
    </div>
  );
};

/** Stable idempotency key for one logical operation: minted on first submit,
 * reused across retries after an uncertain outcome, cleared only on success. */
export function useStableIdempotencyKey(prefix: string) {
  const ref = useRef<string | null>(null);
  return {
    get: () => {
      if (!ref.current) {
        ref.current = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      }
      return ref.current;
    },
    clear: () => {
      ref.current = null;
    },
  };
}

/** User-facing message for a failed mutation, honouring typed ApiError flags. */
export function mutationErrorMessage(e: any, fallback = 'The request failed. Please try again.'): string {
  if (e?.isSessionExpired) return 'Your session has expired. Please sign in again.';
  if (e?.isForbidden) return 'You do not have permission to perform this action.';
  if (e?.isOffline) return 'You appear to be offline. Check your connection and try again.';
  return e?.message || fallback;
}

export const inputCls = 'app-input';
export const inputClsModal = 'app-input';

export const Btn: React.FC<{
  onClick: () => void;
  children: React.ReactNode;
  variant?: 'primary' | 'ghost' | 'danger' | 'success';
  disabled?: boolean;
  type?: 'button' | 'submit';
}> = ({ onClick, children, variant = 'primary', disabled, type = 'button' }) => {
  const cls: Record<string, string> = {
    primary: 'btn modal-btn-primary',
    success: 'btn modal-btn-primary',
    danger: 'btn modal-btn-danger',
    ghost: 'btn btn-secondary modal-btn-secondary',
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`${cls[variant]} disabled:cursor-not-allowed disabled:opacity-50`}
    >
      {children}
    </button>
  );
};
