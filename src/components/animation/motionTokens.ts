/**
 * Shared SaaS motion tokens for Prime ERP.
 *
 * Designed for crisp, Linear/Stripe-grade pacing:
 * - Fast micro-interactions (150-240ms)
 * - Smooth module transitions (350-420ms)
 * - Sequential KPI reveals & counting (800-1,100ms)
 * - Progressive SVG chart draws & staggered bar growth (650-1,250ms)
 * - Circular spotlight reveals (750-850ms)
 */

export const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];
export const EASE_SMOOTH: [number, number, number, number] = [0.22, 1, 0.36, 1];
export const EASE_IN_OUT: [number, number, number, number] = [0.4, 0, 0.2, 1];

export const MOTION_DURATIONS = {
  pageEnter: 0.36,
  pageExit: 0.18,
  cardEnter: 0.4,
  cardStagger: 0.055,
  kpiCountMs: 950,
  lineDraw: 1.15,
  areaFade: 0.85,
  barGrow: 0.7,
  barStagger: 0.032,
  donutDraw: 0.85,
  spotlightMs: 820,
  navGlide: 0.22,
  hover: 0.18,
} as const;

/**
 * Detect automated unit-test runs (Vitest / jsdom) so existing view tests that
 * inspect rendered numbers immediately after async data loads don't flake
 * mid-animation, while dedicated animation tests can pass `forceAnimate`.
 */
export function isTestEnvironment(): boolean {
  try {
    if (typeof import.meta !== 'undefined' && (import.meta as any).env?.MODE === 'test') {
      return true;
    }
  } catch {
    // ignore
  }
  return typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
}

/**
 * Exponential ease-out curve matching `EASE_OUT_EXPO` for requestAnimationFrame loops.
 */
export function easeOutExpo(progress: number): number {
  const clamped = Math.max(0, Math.min(1, progress));
  return clamped === 1 ? 1 : 1 - Math.pow(2, -10 * clamped);
}
