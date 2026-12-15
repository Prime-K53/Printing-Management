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
  /**
   * Controlled dismissal. When provided, the splash does NOT auto-dismiss on
   * the hold timer: progress creeps to 90% and holds there until `ready` is
   * true and `minimumHoldMs` has elapsed since mount, then sweeps to 100%
   * and exits. Omit (`undefined`) for the legacy timer-driven boot splash.
   * Skip / Escape still dismiss immediately in either mode.
   */
  ready?: boolean;
  /** Minimum on-screen time in controlled mode before the exit may begin. */
  minimumHoldMs?: number;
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
/**
 * Controlled mode: time to sweep from the waiting fraction (90%) to 100%
 * once `ready` arrives, before the exit transition begins.
 */
export const APP_SPLASH_COMPLETE_MS = 250;
/**
 * Controlled workspace phase minimum hold. Deliberately short: after a fresh
 * sign-in the splash exists to cover the workspace/dashboard load, so it
 * should exit as soon as that load completes rather than imposing the boot
 * brand beat — this only prevents a sub-frame flash when data is cached.
 */
export const APP_SPLASH_WORKSPACE_MIN_HOLD_MS = 400;

const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];
/** Progress-bar entrance delay; the sweep fills the remainder of the hold. */
const PROGRESS_DELAY_MS = 200;
/** Controlled mode: progress settles here and holds while waiting for `ready`. */
const WAITING_FRACTION = 0.9;
/** Controlled mode: time for the progress creep up to the waiting fraction. */
const WAITING_CREEP_MS = 1600;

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

/**
 * Boot splash: one centred brand lockup on a light ground — gradient disc
 * mark with a soft glow, two-tone wordmark, letterspaced tagline, and a
 * single wide progress hairline driven by the hold timer / ready signal.
 * Motion is limited to the lockup entrance and the (loading) progress
 * sweep; there are no looping decorative animations. Colours come from the
 * repo token system (brand teal gradient + emerald accent for "ERP"),
 * mapped from the reference design's blue/green palette.
 *
 * Dismissal contract: Escape, the visible Skip button, or the hold timer —
 * each guarded so `onRevealStart` fires exactly once. The progress is a real
 * `progressbar` (value + valuetext) and the lockup is a `status` region.
 * Reduced-motion users get a shortened, fade-only presentation.
 *
 * Controlled mode (`ready` provided): the hold timer is disabled. Progress
 * creeps to 90% and holds ("Almost ready") until `ready` flips true and the
 * minimum hold has elapsed, then sweeps to 100% over
 * `APP_SPLASH_COMPLETE_MS` and exits. This is how the post-sign-in splash
 * stays up exactly until the dashboard's initial load completes, instead of
 * exiting on a fixed theatrical timer (or leaving a bare spinner behind).
 */
export const AppSplashScreen: React.FC<AppSplashScreenProps> = ({
  onRevealStart,
  onComplete,
  ready,
  minimumHoldMs,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const [visible, setVisible] = useState(true);
  const [unmounted, setUnmounted] = useState(false);
  const [percent, setPercent] = useState(() => (prefersReducedMotion ? 100 : 0));
  const dismissedRef = useRef(false);

  const holdMs = prefersReducedMotion ? APP_SPLASH_REDUCED_HOLD_MS : APP_SPLASH_HOLD_MS;
  const exitMs = prefersReducedMotion ? APP_SPLASH_REDUCED_EXIT_MS : APP_SPLASH_EXIT_MS;
  const statusMessage = statusForPercent(percent);

  const isControlled = ready !== undefined;
  const mountedAtRef = useRef(Date.now());
  const minimumHoldMsResolved = Math.max(0, minimumHoldMs ?? holdMs);
  const effectiveMinimumHoldMs = prefersReducedMotion
    ? Math.min(minimumHoldMsResolved, APP_SPLASH_REDUCED_HOLD_MS)
    : minimumHoldMsResolved;

  // Single progress value drives the bar sweep; percent state mirrors it for
  // the progressbar semantics and the visible readout.
  const progress = useMotionValue(prefersReducedMotion ? 1 : 0);

  useMotionValueEvent(progress, 'change', value => {
    const next = Math.min(100, Math.max(0, Math.round(value * 100)));
    setPercent(prev => (prev === next ? prev : next));
  });

  // Progress driver. Uncontrolled: linear sweep to 100% across the hold
  // (percent tracks elapsed time honestly; an eased sweep would rush to ~90%
  // then crawl). Controlled & waiting: creep to the 90% waiting fraction and
  // hold there — the bar must not claim completion before the workspace is
  // actually ready. Controlled-completion is driven by the effect below.
  useEffect(() => {
    if (isControlled) {
      if (prefersReducedMotion) {
        const controls = animate(progress, 1, { duration: 0.1, ease: 'linear' });
        return () => controls.stop();
      }
      if (!ready) {
        const controls = animate(progress, WAITING_FRACTION, {
          duration: WAITING_CREEP_MS / 1000,
          delay: PROGRESS_DELAY_MS / 1000,
          ease: 'linear',
        });
        return () => controls.stop();
      }
      return;
    }
    const controls = animate(progress, 1, {
      duration: prefersReducedMotion
        ? 0.1
        : Math.max(0, holdMs - PROGRESS_DELAY_MS) / 1000,
      delay: prefersReducedMotion ? 0 : PROGRESS_DELAY_MS / 1000,
      ease: 'linear',
    });
    return () => controls.stop();
  }, [progress, prefersReducedMotion, holdMs, isControlled, ready]);

  const dismiss = useCallback(() => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    onRevealStart?.();
    setVisible(false);
  }, [onRevealStart]);

  // Controlled completion: once `ready` arrives, wait out any remaining
  // minimum hold, sweep the bar to 100%, then dismiss. Both steps are plain
  // timers (the animation is cosmetic) so dismissal stays deterministic
  // even if a frame callback is throttled in a background tab.
  useEffect(() => {
    if (!isControlled || !ready || dismissedRef.current) return;

    const elapsedMs = Date.now() - mountedAtRef.current;
    const waitMs = Math.max(0, effectiveMinimumHoldMs - elapsedMs);
    const completeMs = prefersReducedMotion ? 0 : APP_SPLASH_COMPLETE_MS;

    let controls: ReturnType<typeof animate> | undefined;
    const startTimer = window.setTimeout(() => {
      controls = animate(progress, 1, { duration: completeMs / 1000, ease: 'linear' });
    }, waitMs);
    const dismissTimer = window.setTimeout(dismiss, waitMs + completeMs);

    return () => {
      window.clearTimeout(startTimer);
      window.clearTimeout(dismissTimer);
      controls?.stop();
    };
  }, [isControlled, ready, effectiveMinimumHoldMs, prefersReducedMotion, progress, dismiss]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss();
    };
    window.addEventListener('keydown', handleKey);

    // Controlled mode has no hold timer: dismissal waits for `ready`
    // (completion effect above) or an explicit Skip / Escape.
    if (isControlled) {
      return () => {
        window.removeEventListener('keydown', handleKey);
      };
    }

    const timer = window.setTimeout(dismiss, holdMs);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', handleKey);
    };
  }, [dismiss, holdMs, isControlled]);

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
          className="fixed inset-0 z-[100] flex select-none items-center justify-center overflow-hidden bg-gradient-to-b from-white via-brand-50 to-slate-100 text-slate-900"
        >
          {/* Centerpiece lockup — the only entrance animation on screen */}
          <motion.div
            initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, ease: EASE_OUT_EXPO }}
            className="relative z-10 w-full max-w-lg px-6"
          >
            <div
              role="status"
              aria-label="Prime ERP System is loading"
              className="flex flex-col items-center text-center"
            >
              {/* Brand mark: gradient disc with the Prime initial and a soft
                  glow (decorative; the wordmark below carries the name) */}
              <span aria-hidden="true" className="relative flex h-28 w-28 items-center justify-center">
                <span className="absolute inset-0 scale-110 rounded-full bg-brand-400/30 blur-2xl" />
                <span
                  className="relative flex h-full w-full items-center justify-center rounded-full shadow-pop"
                  style={{
                    background:
                      'linear-gradient(145deg, var(--color-brand-500) 0%, var(--color-brand-700) 100%)',
                  }}
                >
                  <span className="font-sans text-6xl font-bold text-white">P</span>
                </span>
              </span>

              <h1 className="mt-9 font-sans text-4xl font-semibold leading-[1.08] tracking-tight text-balance sm:text-5xl">
                <span className="text-brand-700">Prime</span>{' '}
                <span className="text-emerald-600">ERP</span>{' '}
                <span className="text-brand-700">System</span>
              </h1>

              <p className="mt-3.5 text-[11px] font-medium uppercase tracking-[0.35em] text-slate-400">
                Powered by AI
              </p>

              {/* Determinate progress, synced to the hold timer / ready signal */}
              <div className="mt-12 w-full">
                <div
                  role="progressbar"
                  aria-label="Loading workspace"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                  aria-valuetext={`${statusMessage} (${percent}%)`}
                  className="h-1 overflow-hidden rounded-full bg-slate-200"
                >
                  <motion.div
                    className="h-1 w-full origin-left rounded-full"
                    style={{
                      scaleX: progress,
                      background:
                        'linear-gradient(90deg, var(--color-brand-600) 0%, var(--color-brand-400) 100%)',
                    }}
                  />
                </div>
                <p className="mt-3.5 text-xs font-medium text-slate-500">{statusMessage}</p>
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
            className="absolute right-10 bottom-10 z-10 inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-slate-300 bg-white/70 px-4 text-sm font-medium text-slate-600 shadow-card transition-colors hover:border-slate-400 hover:bg-white hover:text-slate-900 active:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
          >
            Skip
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
            <kbd
              aria-hidden="true"
              className="hidden rounded border border-slate-300 px-1.5 font-mono text-[10px] leading-5 text-slate-500 sm:inline-block"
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
