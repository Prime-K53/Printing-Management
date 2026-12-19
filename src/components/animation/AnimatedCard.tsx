import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { EASE_OUT_EXPO, isTestEnvironment, MOTION_DURATIONS } from './motionTokens';

export interface AnimatedCardProps {
  children: React.ReactNode;
  /** Sequential index for staggered entrance (clamped to avoid long trailing waits). */
  index?: number;
  /** Optional explicit delay in seconds (overrides index-based stagger if provided). */
  delay?: number;
  /** Apply subtle lift & press micro-interaction for clickable / KPI cards. */
  interactive?: boolean;
  /** Force animation even inside test environments. */
  forceAnimate?: boolean;
  className?: string;
}

/**
 * Staggered entrance + subtle hover elevation wrapper for KPI cards & panels.
 * Runs entrance only on mount (not on every unrelated re-render).
 */
export const AnimatedCard: React.FC<AnimatedCardProps> = ({
  children,
  index = 0,
  delay,
  interactive = false,
  forceAnimate = false,
  className = '',
}) => {
  const prefersReducedMotion = useReducedMotion();
  const skipAnimation = Boolean(prefersReducedMotion) || (!forceAnimate && isTestEnvironment());
  const computedDelay =
    typeof delay === 'number'
      ? delay
      : Math.min(index, 8) * MOTION_DURATIONS.cardStagger;

  if (skipAnimation) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 12, scale: 0.986 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{
        duration: MOTION_DURATIONS.cardEnter,
        delay: computedDelay,
        ease: EASE_OUT_EXPO,
      }}
      whileHover={
        interactive
          ? {
              y: -2,
              transition: { duration: MOTION_DURATIONS.hover, ease: EASE_OUT_EXPO },
            }
          : undefined
      }
      whileTap={
        interactive
          ? {
              scale: 0.992,
              transition: { duration: 0.1 },
            }
          : undefined
      }
      className={className}
      style={{ willChange: 'transform, opacity' }}
    >
      {children}
    </motion.div>
  );
};
