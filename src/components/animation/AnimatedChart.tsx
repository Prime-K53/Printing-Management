import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { EASE_OUT_EXPO, isTestEnvironment, MOTION_DURATIONS } from './motionTokens';

export interface AnimatedSvgPathProps extends React.SVGProps<SVGPathElement> {
  /** Changing `animationKey` triggers a clean progressive redraw on timeframe/filter switch. */
  animationKey?: string | number;
  duration?: number;
  delay?: number;
  forceAnimate?: boolean;
}

/**
 * Progressive left-to-right SVG line draw using GPU-friendly `pathLength`.
 */
export const AnimatedSvgPath: React.FC<AnimatedSvgPathProps> = ({
  animationKey,
  duration = MOTION_DURATIONS.lineDraw,
  delay = 0,
  forceAnimate = false,
  d,
  ...rest
}) => {
  const prefersReducedMotion = useReducedMotion();
  const skip = Boolean(prefersReducedMotion) || (!forceAnimate && isTestEnvironment());

  if (skip) {
    return <path d={d} {...rest} />;
  }

  return (
    <motion.path
      key={animationKey}
      d={d}
      initial={{ pathLength: 0, opacity: 0.25 }}
      animate={{ pathLength: 1, opacity: 1 }}
      transition={{
        pathLength: { duration, delay, ease: EASE_OUT_EXPO },
        opacity: { duration: Math.min(0.45, duration * 0.4), delay },
      }}
      {...(rest as any)}
    />
  );
};

export interface AnimatedSvgAreaProps extends React.SVGProps<SVGPathElement> {
  animationKey?: string | number;
  duration?: number;
  delay?: number;
  forceAnimate?: boolean;
}

/**
 * Smooth SVG gradient area fade-in synced beneath progressive line draws.
 */
export const AnimatedSvgArea: React.FC<AnimatedSvgAreaProps> = ({
  animationKey,
  duration = MOTION_DURATIONS.areaFade,
  delay = 0.16,
  forceAnimate = false,
  d,
  ...rest
}) => {
  const prefersReducedMotion = useReducedMotion();
  const skip = Boolean(prefersReducedMotion) || (!forceAnimate && isTestEnvironment());

  if (skip) {
    return <path d={d} {...rest} />;
  }

  return (
    <motion.path
      key={animationKey}
      d={d}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration, delay, ease: EASE_OUT_EXPO }}
      {...(rest as any)}
    />
  );
};

export interface AnimatedSvgBarProps extends React.SVGProps<SVGRectElement> {
  /** Index controls staggered upward bar growth from baseline. */
  index?: number;
  duration?: number;
  forceAnimate?: boolean;
}

/**
 * Staggered SVG column bar growing upward from its baseline (`scaleY: 0 -> 1`).
 */
export const AnimatedSvgBar: React.FC<AnimatedSvgBarProps> = ({
  index = 0,
  duration = MOTION_DURATIONS.barGrow,
  forceAnimate = false,
  y,
  height,
  style,
  ...rest
}) => {
  const prefersReducedMotion = useReducedMotion();
  const skip = Boolean(prefersReducedMotion) || (!forceAnimate && isTestEnvironment());

  if (skip) {
    return <rect y={y} height={height} style={style} {...rest} />;
  }

  const safeY = typeof y === 'number' && Number.isFinite(y) ? y : 0;
  const safeHeight = typeof height === 'number' && Number.isFinite(height) ? Math.max(0, height) : 0;

  return (
    <motion.rect
      y={safeY}
      height={safeHeight}
      initial={{ scaleY: 0, opacity: 0.45, y: safeY, height: safeHeight }}
      animate={{ scaleY: 1, opacity: 1, y: safeY, height: safeHeight }}
      transition={{
        scaleY: {
          duration,
          delay: Math.min(index, 16) * MOTION_DURATIONS.barStagger,
          ease: EASE_OUT_EXPO,
        },
        opacity: {
          duration: 0.3,
          delay: Math.min(index, 16) * MOTION_DURATIONS.barStagger,
        },
        y: { duration: 0.45, ease: EASE_OUT_EXPO },
        height: { duration: 0.45, ease: EASE_OUT_EXPO },
      }}
      style={{
        transformBox: 'fill-box',
        transformOrigin: 'bottom center',
        willChange: 'transform, opacity',
        ...style,
      }}
      {...(rest as any)}
    />
  );
};

export interface AnimatedHorizontalBarProps {
  /** Target fill percentage (0-100). */
  percent: number;
  index?: number;
  className?: string;
  forceAnimate?: boolean;
}

/**
 * Smooth horizontal bar reveal (`scaleX: 0 -> 1` from left) for inline analytics & trend lists.
 */
export const AnimatedHorizontalBar: React.FC<AnimatedHorizontalBarProps> = ({
  percent,
  index = 0,
  className = '',
  forceAnimate = false,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const skip = Boolean(prefersReducedMotion) || (!forceAnimate && isTestEnvironment());
  const clamped = Math.max(0, Math.min(100, percent));

  if (skip) {
    return <div className={className} style={{ width: `${clamped}%` }} />;
  }

  return (
    <motion.div
      className={className}
      initial={{ scaleX: 0 }}
      animate={{ scaleX: 1 }}
      transition={{
        duration: MOTION_DURATIONS.barGrow,
        delay: Math.min(index, 14) * MOTION_DURATIONS.barStagger,
        ease: EASE_OUT_EXPO,
      }}
      style={{
        width: `${clamped}%`,
        transformOrigin: 'left center',
        willChange: 'transform',
      }}
    />
  );
};
