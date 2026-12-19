import React, { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'motion/react';
import { easeOutExpo, isTestEnvironment, MOTION_DURATIONS } from './motionTokens';

export interface AnimatedCounterProps {
  /** Authoritative database-derived target number. */
  value: number;
  /** Formats any intermediate or final number into display text (currency, compact, %, integer). */
  formatter?: (val: number) => string;
  /** Duration in milliseconds (defaults to 950ms). */
  durationMs?: number;
  /** Optional stagger delay in milliseconds before counting begins. */
  delayMs?: number;
  /** Start from 0 when mounting with a non-zero target (defaults to true). */
  animateOnMount?: boolean;
  /** Force animation even inside test environments (used by unit tests). */
  forceAnimate?: boolean;
  className?: string;
  title?: string;
  ariaLabel?: string;
}

const defaultFormatter = (val: number) => Math.round(val).toLocaleString();

/**
 * Smooth counting animation for ERP financial & operational KPIs.
 *
 * - Counts from 0 to actual value on initial data load, and smoothly
 *   interpolates from previous value to new value when filters/tabs change.
 * - Always terminates cleanly at the exact authoritative `value`.
 * - Never restarts on unrelated component re-renders when `value` is unchanged.
 */
export const AnimatedCounter: React.FC<AnimatedCounterProps> = ({
  value,
  formatter = defaultFormatter,
  durationMs = MOTION_DURATIONS.kpiCountMs,
  delayMs = 0,
  animateOnMount = true,
  forceAnimate = false,
  className = '',
  title,
  ariaLabel,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const safeTarget = Number.isFinite(value) ? value : 0;
  const skipAnimation = Boolean(prefersReducedMotion) || (!forceAnimate && isTestEnvironment());

  const [displayValue, setDisplayValue] = useState<number>(() =>
    skipAnimation || !animateOnMount ? safeTarget : 0
  );

  const prevTargetRef = useRef<number>(skipAnimation || !animateOnMount ? safeTarget : 0);
  const currentRenderedRef = useRef<number>(skipAnimation || !animateOnMount ? safeTarget : 0);

  useEffect(() => {
    currentRenderedRef.current = displayValue;
  }, [displayValue]);

  useEffect(() => {
    if (skipAnimation) {
      prevTargetRef.current = safeTarget;
      currentRenderedRef.current = safeTarget;
      setDisplayValue(safeTarget);
      return;
    }

    if (prevTargetRef.current === safeTarget && currentRenderedRef.current === safeTarget) {
      return;
    }

    const fromValue = currentRenderedRef.current;
    prevTargetRef.current = safeTarget;

    if (Math.abs(safeTarget - fromValue) < 1e-6) {
      setDisplayValue(safeTarget);
      return;
    }

    let rafId = 0;
    let delayTimer: number | null = null;
    let startTime: number | null = null;
    const totalDuration = Math.max(120, durationMs);

    const step = (now: number) => {
      if (startTime === null) {
        startTime = now;
      }
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / totalDuration);
      const eased = easeOutExpo(progress);
      const next = fromValue + (safeTarget - fromValue) * eased;

      if (progress >= 1) {
        currentRenderedRef.current = safeTarget;
        setDisplayValue(safeTarget);
        return;
      }

      currentRenderedRef.current = next;
      setDisplayValue(next);
      rafId = window.requestAnimationFrame(step);
    };

    const begin = () => {
      rafId = window.requestAnimationFrame(step);
    };

    if (delayMs > 0) {
      delayTimer = window.setTimeout(begin, delayMs);
    } else {
      begin();
    }

    return () => {
      if (delayTimer !== null) {
        window.clearTimeout(delayTimer);
      }
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [safeTarget, durationMs, delayMs, skipAnimation]);

  const renderedValue = skipAnimation ? safeTarget : displayValue;

  return (
    <span
      className={`tabular-nums ${className}`.trim()}
      title={title}
      aria-label={ariaLabel}
    >
      {formatter(renderedValue)}
    </span>
  );
};
