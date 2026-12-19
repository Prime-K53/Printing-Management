import React, { useId } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { EASE_OUT_EXPO, isTestEnvironment, MOTION_DURATIONS } from './motionTokens';

export interface AnimatedNavIndicatorProps {
  /** Shared layout group key so the active highlight glides smoothly across items. */
  layoutGroupId: string;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Smooth gliding indicator (`layoutId`) for tabs, segmented controls, and nav rails.
 */
export const AnimatedNavIndicator: React.FC<AnimatedNavIndicatorProps> = ({
  layoutGroupId,
  className = '',
  style,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const skip = Boolean(prefersReducedMotion) || isTestEnvironment();

  if (skip) {
    return <span aria-hidden="true" className={className} style={style} />;
  }

  return (
    <motion.span
      layoutId={layoutGroupId}
      aria-hidden="true"
      className={className}
      style={style}
      transition={{
        type: 'spring',
        stiffness: 440,
        damping: 36,
        mass: 0.75,
        duration: MOTION_DURATIONS.navGlide,
      }}
    />
  );
};

export function useMotionLayoutId(prefix: string): string {
  const uid = useId().replace(/:/g, '');
  return `${prefix}-${uid}`;
}

export interface StaggeredRevealProps {
  children: React.ReactNode;
  index?: number;
  className?: string;
}

/**
 * Lightweight list/chip entrance helper for subtle sequential reveals.
 */
export const StaggeredReveal: React.FC<StaggeredRevealProps> = ({
  children,
  index = 0,
  className = '',
}) => {
  const prefersReducedMotion = useReducedMotion();
  const skip = Boolean(prefersReducedMotion) || isTestEnvironment();

  if (skip) {
    return <div className={className}>{children}</div>;
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: 0.34,
        delay: Math.min(index, 10) * 0.04,
        ease: EASE_OUT_EXPO,
      }}
      className={className}
    >
      {children}
    </motion.div>
  );
};
