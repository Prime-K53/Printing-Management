import React from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { EASE_IN_OUT, EASE_OUT_EXPO, isTestEnvironment, MOTION_DURATIONS } from './motionTokens';

export interface ContentRevealProps {
  /** Whether the async section is still waiting on initial uncached data. */
  loading: boolean;
  /** Optional loading fallback rendered when `loading` is true. */
  fallback?: React.ReactNode;
  /** Actual resolved content rendered once `!loading`. */
  children: React.ReactNode;
  /** Optional key for smoothly transitioning between loaded datasets (e.g. report tabs). */
  revealKey?: string | number;
  className?: string;
  /** Vertical travel in pixels on entry (defaults to 8px). */
  yOffset?: number;
}

/**
 * Coordinates async data transitions so resolving a fetch glides real content
 * into view (`opacity + translateY`) instead of hard-snapping out of a skeleton.
 *
 * Uses `initial={false}` so pre-cached views mount immediately alongside `PageTransition`
 * without double-fading, while `loading: true -> false` animates the loaded content in.
 */
export const ContentReveal: React.FC<ContentRevealProps> = ({
  loading,
  fallback = null,
  children,
  revealKey = 'ready',
  className = '',
  yOffset = 8,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const skipAnimation = Boolean(prefersReducedMotion) || isTestEnvironment();

  if (skipAnimation) {
    return <div className={className}>{loading ? fallback : children}</div>;
  }

  return (
    <AnimatePresence mode="wait" initial={false}>
      {loading ? (
        <motion.div
          key="content-loading"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: { duration: 0.16, ease: EASE_IN_OUT } }}
          exit={{ opacity: 0, transition: { duration: 0.09, ease: EASE_IN_OUT } }}
          className={className}
        >
          {fallback}
        </motion.div>
      ) : (
        <motion.div
          key={`content-${String(revealKey)}`}
          initial={{ opacity: 0, y: yOffset }}
          animate={{
            opacity: 1,
            y: 0,
            transition: {
              duration: MOTION_DURATIONS.pageEnter * 0.85,
              ease: EASE_OUT_EXPO,
            },
          }}
          exit={{
            opacity: 0,
            y: -Math.min(4, Math.round(yOffset * 0.5)),
            transition: {
              duration: 0.12,
              ease: EASE_IN_OUT,
            },
          }}
          className={className}
          style={{ willChange: 'transform, opacity' }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
};
