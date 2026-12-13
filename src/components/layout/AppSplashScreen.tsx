import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
} from 'motion/react';
import { ArrowRight } from 'lucide-react';

export interface AppSplashScreenProps {
  /** Called once the splash exit transition begins so the underlying app can settle in. */
  onRevealStart?: () => void;
  /** Called after the exit animation completes and the splash unmounts. */
  onComplete?: () => void;
}

/**
 * Total on-screen time, exit transition included. Deliberately brief: the app
 * mounts and loads behind the splash, so a long theatrical hold only delays
 * the login screen / workspace. 2.6s keeps a brand beat without taxing
 * return visits.
 */
export const APP_SPLASH_TOTAL_MS = 2600;
/** Exit transition length before unmount. */
export const APP_SPLASH_EXIT_MS = 600;
/** Visible hold before the exit transition starts. */
export const APP_SPLASH_HOLD_MS = APP_SPLASH_TOTAL_MS - APP_SPLASH_EXIT_MS;
/** Shortened timings for users who prefer reduced motion (800ms total). */
export const APP_SPLASH_REDUCED_HOLD_MS = 650;
export const APP_SPLASH_REDUCED_EXIT_MS = 150;

const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];
/** Progress-bar entrance delay; the sweep fills the remainder of the hold. */
const PROGRESS_DELAY_MS = 200;

const STATUS_MESSAGES: readonly string[] = [
  'Preparing your workspace',
  'Loading books, registers & balances',
  'Opening print production',
  'Almost ready',
  'Welcome back',
];

/** Status step for a 0–100 percent value (steps fire at 30 / 60 / 85 / 100). */
function statusForPercent(percent: number): string {
  if (percent >= 100) return STATUS_MESSAGES[4];
  if (percent >= 85) return STATUS_MESSAGES[3];
  if (percent >= 60) return STATUS_MESSAGES[2];
  if (percent >= 30) return STATUS_MESSAGES[1];
  return STATUS_MESSAGES[0];
}

/** Static print-registration crop marks framing the viewport (decorative). */
const CROP_MARKS: readonly string[] = [
  'left-4 top-4 border-l border-t',
  'right-4 top-4 border-r border-t',
  'bottom-4 left-4 border-b border-l',
  'bottom-4 right-4 border-b border-r',
];

/**
 * Boot splash (UI UX Pro Max · Minimalism & Swiss Style, adapted to the repo
 * token system): one centred brand lockup on deep forest teal, a single
 * gold progress hairline driven by the hold timer, and print crop marks as
 * the only decoration. Motion is limited to the lockup entrance and the
 * (loading) progress sweep; there are no looping decorative animations.
 *
 * Dismissal contract: Escape, the visible Skip button, or the hold timer —
 * each guarded so `onRevealStart` fires exactly once. The progress is a real
 * `progressbar` (value + valuetext) and the lockup is a `status` region.
 * Reduced-motion users get a shortened, fade-only presentation.
 */
export const AppSplashScreen: React.FC<AppSplashScreenProps> = ({
  onRevealStart,
  onComplete,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const [visible, setVisible] = useState(true);
  const [unmounted, setUnmounted] = useState(false);
  const [percent, setPercent] = useState(() => (prefersReducedMotion ? 100 : 0));
  const dismissedRef = useRef(false);

  const holdMs = prefersReducedMotion ? APP_SPLASH_REDUCED_HOLD_MS : APP_SPLASH_HOLD_MS;
  const exitMs = prefersReducedMotion ? APP_SPLASH_REDUCED_EXIT_MS : APP_SPLASH_EXIT_MS;
  const statusMessage = statusForPercent(percent);

  // Single progress value drives the bar sweep; percent state mirrors it for
  // the progressbar semantics and the visible readout.
  const progress = useMotionValue(prefersReducedMotion ? 1 : 0);

  useMotionValueEvent(progress, 'change', value => {
    const next = Math.min(100, Math.max(0, Math.round(value * 100)));
    setPercent(prev => (prev === next ? prev : next));
  });

  // Linear sweep: this splash is timer-driven, so percent should track elapsed
  // time honestly (an eased sweep would rush to ~90% then crawl).
  useEffect(() => {
    const controls = animate(progress, 1, {
      duration: prefersReducedMotion
        ? 0.1
        : Math.max(0, holdMs - PROGRESS_DELAY_MS) / 1000,
      delay: prefersReducedMotion ? 0 : PROGRESS_DELAY_MS / 1000,
      ease: 'linear',
    });
    return () => controls.stop();
  }, [progress, prefersReducedMotion, holdMs]);

  const dismiss = useCallback(() => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    onRevealStart?.();
    setVisible(false);
  }, [onRevealStart]);

  useEffect(() => {
    const timer = window.setTimeout(dismiss, holdMs);

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss();
    };
    window.addEventListener('keydown', handleKey);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', handleKey);
    };
  }, [dismiss, holdMs]);

  if (unmounted) return null;

  return (
    <AnimatePresence
      onExitComplete={() => {
        setUnmounted(true);
        onComplete?.();
      }}
    >
      {visible && (
        <motion.div
          key="app-launch-splash"
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={
            prefersReducedMotion
              ? { opacity: 0, transition: { duration: exitMs / 1000, ease: 'easeOut' } }
              : {
                  opacity: 0,
                  scale: 1.02,
                  filter: 'blur(6px)',
                  transition: { duration: exitMs / 1000, ease: EASE_OUT_EXPO },
                }
          }
          className="fixed inset-0 z-[100] flex select-none items-center justify-center overflow-hidden bg-gradient-to-b from-brand-950 to-brand-900 text-white"
        >
          {/* Print-registration crop marks (static, decorative) */}
          {CROP_MARKS.map(mark => (
            <span
              key={mark}
              aria-hidden="true"
              className={`pointer-events-none absolute h-5 w-5 border-gold-300/35 ${mark}`}
            />
          ))}

          {/* Centerpiece lockup — the only entrance animation on screen */}
          <motion.div
            initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, ease: EASE_OUT_EXPO }}
            className="relative z-10 w-full max-w-md px-6"
          >
            <div
              role="status"
              aria-label="Printing Management System is loading"
              className="flex flex-col items-center text-center"
            >
              {/* Brand mark: printed page with ruled lines (decorative beside the wordmark) */}
              <svg viewBox="0 0 64 64" className="h-14 w-14" fill="none" aria-hidden="true">
                <path
                  d="M17 10h20l10 10v30a4 4 0 0 1-4 4H17a4 4 0 0 1-4-4V14a4 4 0 0 1 4-4z"
                  className="fill-brand-50"
                />
                <path d="M37 10l10 10h-6a4 4 0 0 1-4-4V10z" className="fill-brand-200" />
                <rect x="20" y="27" width="22" height="3.2" rx="1.6" className="fill-brand-600" />
                <rect
                  x="20"
                  y="34"
                  width="16"
                  height="3.2"
                  rx="1.6"
                  className="fill-brand-600"
                  opacity="0.66"
                />
                <rect x="20" y="41" width="19" height="3.2" rx="1.6" className="fill-gold-500" />
              </svg>

              <h1 className="mt-6 font-display text-4xl leading-[1.08] tracking-tight text-balance text-white sm:text-5xl">
                Printing Management System
              </h1>

              <span aria-hidden="true" className="mt-5 h-px w-12 bg-gold-500" />

              <p className="mt-4 text-sm font-medium tracking-wide text-brand-100 sm:text-base">
                Double-Entry Accounting · Print Production · Audit Controls
              </p>

              {/* Determinate progress, synced to the hold timer */}
              <div className="mt-10 w-72 sm:w-80">
                <div
                  role="progressbar"
                  aria-label="Loading workspace"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                  aria-valuetext={`${statusMessage} (${percent}%)`}
                  className="overflow-hidden rounded-full bg-white/15"
                >
                  <motion.div
                    className="h-1 w-full origin-left rounded-full"
                    style={{
                      scaleX: progress,
                      background:
                        'linear-gradient(90deg, var(--color-gold-500) 0%, var(--color-gold-300) 100%)',
                    }}
                  />
                </div>
                <div className="mt-3 flex items-baseline justify-between gap-4">
                  <p className="text-left text-sm font-medium text-brand-100">{statusMessage}</p>
                  <span aria-hidden="true" className="font-mono text-sm text-gold-300 tabular-nums">
                    {percent}%
                  </span>
                </div>
              </div>
            </div>
          </motion.div>

          {/* Skip control — a real button, visible immediately, not a clickable overlay */}
          <button
            type="button"
            onClick={dismiss}
            aria-label="Skip loading screen"
            style={{
              marginBottom: 'var(--safe-bottom)',
              marginRight: 'var(--safe-right)',
            }}
            className="absolute right-10 bottom-10 z-10 inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-white/25 bg-white/5 px-4 text-sm font-medium text-brand-50 transition-colors hover:border-white/40 hover:bg-white/10 active:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-300"
          >
            Skip
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
            <kbd
              aria-hidden="true"
              className="hidden rounded border border-white/25 px-1.5 font-mono text-[10px] leading-5 text-brand-100 sm:inline-block"
            >
              Esc
            </kbd>
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default AppSplashScreen;
