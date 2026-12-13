import React, { useCallback, useEffect, useRef, useState } from 'react';

/** Total on-screen time, including the exit transition. */
export const SPLASH_DURATION_MS = 5000;
/** Exit transition length (fade + rise + blur) before unmount. */
export const SPLASH_EXIT_MS = 600;
/** Shortened total for users who prefer reduced motion. */
export const SPLASH_REDUCED_MOTION_MS = 800;

interface SplashTimings {
  reducedMotion: boolean;
  exitMs: number;
  totalMs: number;
  holdMs: number;
}

function resolveTimings(durationMs: number): SplashTimings {
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const exitMs = reducedMotion ? 150 : SPLASH_EXIT_MS;
  const totalMs = reducedMotion ? Math.min(durationMs, SPLASH_REDUCED_MOTION_MS) : durationMs;
  return { reducedMotion, exitMs, totalMs, holdMs: Math.max(0, totalMs - exitMs) };
}

export interface SplashScreenProps {
  /** Total visible time in ms, exit transition included. Defaults to 5000. */
  durationMs?: number;
  /** Called once the exit transition has completed. */
  onFinished?: () => void;
}

/**
 * Premium boot splash: brand mark, serif wordmark, gold progress hairline and
 * ambient teal glow, exiting with a fade/rise/blur. Rendered as an overlay
 * above the already-mounted app so session/data loading proceeds behind it.
 * Clicking or pressing Escape skips to the exit transition.
 */
export const SplashScreen: React.FC<SplashScreenProps> = ({
  durationMs = SPLASH_DURATION_MS,
  onFinished,
}) => {
  const [timings] = useState<SplashTimings>(() => resolveTimings(durationMs));
  const [exiting, setExiting] = useState(false);
  const finishedRef = useRef(false);
  const finishTimerRef = useRef<number | null>(null);

  const finish = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onFinished?.();
  }, [onFinished]);

  const startExit = useCallback(() => {
    setExiting(prev => {
      if (prev) return prev;
      if (finishTimerRef.current !== null) window.clearTimeout(finishTimerRef.current);
      finishTimerRef.current = window.setTimeout(finish, timings.exitMs);
      return true;
    });
  }, [finish, timings.exitMs]);

  useEffect(() => {
    const holdTimer = window.setTimeout(startExit, timings.holdMs);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') startExit();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(holdTimer);
      if (finishTimerRef.current !== null) window.clearTimeout(finishTimerRef.current);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [startExit, timings.holdMs]);

  return (
    <div
      className="splash-screen"
      data-state={exiting ? 'exiting' : 'visible'}
      role="status"
      aria-label="Printing Management System is loading"
      aria-hidden={exiting || undefined}
      onClick={startExit}
    >
      <div aria-hidden="true" className="splash-accent" />
      <div aria-hidden="true" className="splash-glow splash-glow-a" />
      <div aria-hidden="true" className="splash-glow splash-glow-b" />

      <div className="splash-content">
        <div className="splash-rise" style={{ '--splash-delay': '0ms' } as React.CSSProperties}>
          <span className="splash-mark-wrap">
            <span aria-hidden="true" className="splash-mark-ring" />
            <span aria-hidden="true" className="splash-mark-ring splash-mark-ring-delayed" />
            <span className="brand-mark splash-mark">PM</span>
          </span>
        </div>

        <h1
          className="splash-rise splash-wordmark"
          style={{ '--splash-delay': '140ms' } as React.CSSProperties}
        >
          Printing Management System
        </h1>

        <div
          className="splash-rise splash-rule"
          aria-hidden="true"
          style={{ '--splash-delay': '280ms' } as React.CSSProperties}
        >
          <span className="splash-rule-line" />
          <span className="splash-rule-diamond" />
          <span className="splash-rule-line" />
        </div>

        <p
          className="splash-rise splash-tagline"
          style={{ '--splash-delay': '380ms' } as React.CSSProperties}
        >
          Double-Entry Accounting &amp; Exam Production
        </p>

        <div
          className="splash-rise"
          style={{ '--splash-delay': '520ms' } as React.CSSProperties}
        >
          <div
            className="splash-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Loading workspace"
          >
            <div
              className="splash-progress"
              style={{
                animationDuration: timings.reducedMotion ? '0ms' : `${timings.holdMs}ms`,
              }}
            />
          </div>
          <p className="splash-hint">Preparing your workspace</p>
        </div>
      </div>
    </div>
  );
};

export default SplashScreen;
