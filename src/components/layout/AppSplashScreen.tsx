import React, { useEffect, useState } from 'react';
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from 'motion/react';

export interface AppSplashScreenProps {
  /** Called once the splash exit transition begins so the underlying app can settle in. */
  onRevealStart?: () => void;
  /** Called after the exit animation completes and the splash unmounts. */
  onComplete?: () => void;
}

/** Total on-screen time, exit transition included. */
export const APP_SPLASH_TOTAL_MS = 5000;
/** Exit transition length before unmount. */
export const APP_SPLASH_EXIT_MS = 600;
/** Visible hold before the exit transition starts. */
export const APP_SPLASH_HOLD_MS = APP_SPLASH_TOTAL_MS - APP_SPLASH_EXIT_MS;
/** Shortened timings for users who prefer reduced motion (800ms total). */
export const APP_SPLASH_REDUCED_HOLD_MS = 650;
export const APP_SPLASH_REDUCED_EXIT_MS = 150;

const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];
/** Progress-bar entrance delay; the sweep fills the remainder of the hold. */
const PROGRESS_DELAY_MS = 320;

const STATUS_MESSAGES: readonly string[] = [
  'Preparing your workspace',
  'Loading books, registers & balances',
  'Opening print production',
  'Almost ready',
  'Welcome back',
];

export const AppSplashScreen: React.FC<AppSplashScreenProps> = ({
  onRevealStart,
  onComplete,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const [visible, setVisible] = useState(true);
  const [unmounted, setUnmounted] = useState(false);

  const holdMs = prefersReducedMotion ? APP_SPLASH_REDUCED_HOLD_MS : APP_SPLASH_HOLD_MS;
  const exitMs = prefersReducedMotion ? APP_SPLASH_REDUCED_EXIT_MS : APP_SPLASH_EXIT_MS;

  // Single progress value drives the bar sweep, percentage and status line so
  // all three stay in sync with the hold timer.
  const progress = useMotionValue(prefersReducedMotion ? 1 : 0);
  const progressPercent = useTransform(progress, v => `${Math.min(100, Math.round(v * 100))}%`);
  const statusText = useTransform(progress, [0, 0.3, 0.6, 0.85, 1], [...STATUS_MESSAGES]);

  useEffect(() => {
    const controls = animate(progress, 1, {
      duration: prefersReducedMotion
        ? 0.1
        : Math.max(0, holdMs - PROGRESS_DELAY_MS) / 1000,
      delay: prefersReducedMotion ? 0 : PROGRESS_DELAY_MS / 1000,
      ease: EASE_OUT_EXPO,
    });
    return () => controls.stop();
  }, [progress, prefersReducedMotion, holdMs]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      onRevealStart?.();
      setVisible(false);
    }, holdMs);

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        window.clearTimeout(timer);
        onRevealStart?.();
        setVisible(false);
      }
    };
    window.addEventListener('keydown', handleKey);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', handleKey);
    };
  }, [holdMs, onRevealStart]);

  const dismissNow = () => {
    if (!visible) return;
    onRevealStart?.();
    setVisible(false);
  };

  if (unmounted) return null;

  const cornerTicks = [
    '-left-2 -top-2 border-l border-t',
    '-right-2 -top-2 border-r border-t',
    '-bottom-2 -left-2 border-b border-l',
    '-bottom-2 -right-2 border-b border-r',
  ];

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
          role="dialog"
          aria-modal="false"
          aria-label="Launching Printing Management System"
          onClick={dismissNow}
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={
            prefersReducedMotion
              ? { opacity: 0, transition: { duration: exitMs / 1000, ease: 'easeOut' } }
              : {
                  opacity: 0,
                  scale: 1.035,
                  filter: 'blur(8px)',
                  transition: { duration: exitMs / 1000, ease: EASE_OUT_EXPO },
                }
          }
          className="fixed inset-0 z-[100] flex cursor-pointer select-none items-center justify-center overflow-hidden bg-gradient-to-br from-brand-950 via-brand-900 to-brand-800 text-white"
        >
          {/* Ambient teal & warm gold radial depth (brand tokens) */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(ellipse 75% 65% at 18% 16%, color-mix(in srgb, var(--color-brand-500) 34%, transparent), transparent 62%), radial-gradient(ellipse 65% 60% at 84% 86%, color-mix(in srgb, var(--color-gold-500) 22%, transparent), transparent 60%)',
            }}
          />

          {/* Subtle print-registration hairline grid */}
          <svg
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.06]"
          >
            <defs>
              <pattern
                id="splash-grid"
                width="48"
                height="48"
                patternUnits="userSpaceOnUse"
              >
                <path
                  d="M 48 0 L 0 0 0 48"
                  fill="none"
                  className="stroke-brand-200"
                  strokeWidth="0.75"
                />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#splash-grid)" />
          </svg>

          {/* Animated focal halo, gently breathing while the workspace loads */}
          <motion.div
            aria-hidden="true"
            initial={prefersReducedMotion ? { opacity: 0.35 } : { opacity: 0, scale: 0.72 }}
            animate={
              prefersReducedMotion
                ? { opacity: 0.35, scale: 1 }
                : { opacity: [0, 0.45, 0.38, 0.45], scale: [0.72, 1.05, 1, 1.05] }
            }
            transition={
              prefersReducedMotion
                ? { duration: 1.1, ease: EASE_OUT_EXPO }
                : { duration: 3.6, ease: 'easeInOut', repeat: Infinity }
            }
            className="pointer-events-none absolute h-80 w-80 rounded-full"
            style={{
              background:
                'radial-gradient(circle, color-mix(in srgb, var(--color-brand-400) 32%, transparent) 0%, color-mix(in srgb, var(--color-gold-500) 8%, transparent) 48%, transparent 72%)',
            }}
          />

          {/* Centerpiece Lockup */}
          <div className="relative z-10 flex max-w-lg flex-col items-center px-6 text-center">
            {/* Brand Emblem Card */}
            <motion.div
              initial={
                prefersReducedMotion
                  ? { opacity: 1 }
                  : { opacity: 0, scale: 0.86, y: 14 }
              }
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ duration: 0.56, ease: EASE_OUT_EXPO }}
              className="relative mb-6 flex h-20 w-20 items-center justify-center rounded-2xl border border-white/15 bg-white/[0.07] shadow-pop backdrop-blur-md"
            >
              {/* Subtle corner registration ticks */}
              {cornerTicks.map(tick => (
                <span
                  key={tick}
                  aria-hidden="true"
                  className={`absolute h-2.5 w-2.5 border-gold-300/55 ${tick}`}
                />
              ))}

              <svg
                viewBox="0 0 64 64"
                className="h-12 w-12"
                fill="none"
                aria-hidden="true"
              >
                <motion.path
                  d="M17 10h20l10 10v30a4 4 0 0 1-4 4H17a4 4 0 0 1-4-4V14a4 4 0 0 1 4-4z"
                  className="fill-brand-50"
                  initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.45, delay: 0.1, ease: EASE_OUT_EXPO }}
                />
                <motion.path
                  d="M37 10l10 10h-6a4 4 0 0 1-4-4V10z"
                  className="fill-brand-200"
                  initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.35, delay: 0.22 }}
                />
                <motion.rect
                  x="20"
                  y="27"
                  width="22"
                  height="3.2"
                  rx="1.6"
                  className="fill-brand-600"
                  initial={prefersReducedMotion ? { scaleX: 1 } : { scaleX: 0 }}
                  animate={{ scaleX: 1 }}
                  style={{ transformOrigin: '20px 28.6px' }}
                  transition={{ duration: 0.36, delay: 0.26, ease: EASE_OUT_EXPO }}
                />
                <motion.rect
                  x="20"
                  y="34"
                  width="16"
                  height="3.2"
                  rx="1.6"
                  className="fill-brand-600"
                  opacity="0.72"
                  initial={prefersReducedMotion ? { scaleX: 1 } : { scaleX: 0 }}
                  animate={{ scaleX: 1 }}
                  style={{ transformOrigin: '20px 35.6px' }}
                  transition={{ duration: 0.36, delay: 0.34, ease: EASE_OUT_EXPO }}
                />
                <motion.rect
                  x="20"
                  y="41"
                  width="19"
                  height="3.2"
                  rx="1.6"
                  className="fill-gold-500"
                  initial={prefersReducedMotion ? { scaleX: 1 } : { scaleX: 0 }}
                  animate={{ scaleX: 1 }}
                  style={{ transformOrigin: '20px 42.6px' }}
                  transition={{ duration: 0.36, delay: 0.42, ease: EASE_OUT_EXPO }}
                />
              </svg>
            </motion.div>

            {/* Brand Title */}
            <motion.h1
              initial={
                prefersReducedMotion
                  ? { opacity: 1 }
                  : { opacity: 0, y: 12 }
              }
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.52, delay: 0.16, ease: EASE_OUT_EXPO }}
              className="text-balance font-display text-3xl tracking-tight text-white sm:text-4xl"
            >
              Printing Management System
            </motion.h1>

            {/* Subtitle */}
            <motion.p
              initial={
                prefersReducedMotion
                  ? { opacity: 1 }
                  : { opacity: 0, y: 10 }
              }
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.52, delay: 0.28, ease: EASE_OUT_EXPO }}
              className="mt-2.5 text-sm font-medium tracking-wide text-brand-100/85"
            >
              Double-Entry Accounting · Print Production · Audit Controls
            </motion.p>

            {/* Progress sweep synced to the hold timer, with status + percentage */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.35, delay: PROGRESS_DELAY_MS / 1000 }}
              className="mt-7 w-56 sm:w-64"
            >
              <div className="overflow-hidden rounded-full bg-white/15" aria-hidden="true">
                <motion.div
                  className="h-[3px] w-full origin-left rounded-full shadow-glow"
                  style={{
                    scaleX: progress,
                    background:
                      'linear-gradient(90deg, var(--color-gold-500) 0%, var(--color-gold-300) 45%, var(--color-brand-300) 100%)',
                  }}
                />
              </div>
              <div
                aria-hidden="true"
                className="mt-3 flex items-baseline justify-between gap-4"
              >
                <motion.p className="text-left text-xs font-medium tracking-wide text-brand-100/80">
                  {statusText}
                </motion.p>
                <motion.span className="font-mono text-xs text-gold-300/90">
                  {progressPercent}
                </motion.span>
              </div>
            </motion.div>

            {/* Skip hint */}
            <motion.p
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.4, delay: 0.9 }}
              aria-hidden="true"
              className="mt-10 font-mono text-2xs uppercase tracking-widest text-brand-200/40"
            >
              Press Escape to continue
            </motion.p>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default AppSplashScreen;
