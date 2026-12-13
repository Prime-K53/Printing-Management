/**
 * Typed toast notifications with optional interactive action (e.g. Retry).
 *
 * Previously every toast used a single success tone, so a failure-adjacent
 * message ("Could not post invoice") was rendered with a green check.
 */
export type ToastTone = 'success' | 'error' | 'info' | 'warning';

export interface ToastNoticeOptions {
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}

export interface ToastNotice {
  text: string;
  tone: ToastTone;
  actionLabel?: string;
  onAction?: () => void;
}
