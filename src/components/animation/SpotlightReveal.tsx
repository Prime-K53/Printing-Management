import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { EASE_OUT_EXPO, isTestEnvironment, MOTION_DURATIONS } from './motionTokens';

export interface SpotlightOrigin {
  x: number;
  y: number;
}

export interface TriggerSpotlightOptions {
  /** Click / trigger origin in viewport coordinates or event. Defaults to top-right header region. */
  origin?: React.MouseEvent | React.PointerEvent | MouseEvent | HTMLElement | SpotlightOrigin | null;
  /** Callback executed inside the spotlight transition (e.g. toggling theme or view). */
  onReveal?: () => void;
  /** Optional custom duration in ms (defaults to 820ms). */
  durationMs?: number;
}

interface ActiveSpotlight {
  id: number;
  x: number;
  y: number;
  maxRadius: number;
  durationMs: number;
  usedViewTransition: boolean;
}

interface SpotlightContextValue {
  triggerSpotlight: (options: TriggerSpotlightOptions) => void;
  isAnimating: boolean;
}

const SpotlightContext = createContext<SpotlightContextValue>({
  triggerSpotlight: ({ onReveal }) => {
    onReveal?.();
  },
  isAnimating: false,
});

export function useSpotlight(): SpotlightContextValue {
  return useContext(SpotlightContext);
}

/** Extracts viewport center coordinates from a pointer/mouse event or DOM element. */
export function resolveSpotlightOrigin(
  source?: React.MouseEvent | React.PointerEvent | MouseEvent | HTMLElement | SpotlightOrigin | null
): SpotlightOrigin {
  if (typeof window === 'undefined') {
    return { x: 0, y: 0 };
  }
  const fallback = { x: Math.round(window.innerWidth * 0.88), y: 26 };
  if (!source) return fallback;

  if (typeof (source as HTMLElement).getBoundingClientRect === 'function') {
    const rect = (source as HTMLElement).getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      return {
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
      };
    }
  }

  const evt = source as { clientX?: number; clientY?: number; currentTarget?: HTMLElement | null };
  if (typeof evt.clientX === 'number' && typeof evt.clientY === 'number' && (evt.clientX > 0 || evt.clientY > 0)) {
    return { x: Math.round(evt.clientX), y: Math.round(evt.clientY) };
  }
  if (evt.currentTarget && typeof evt.currentTarget.getBoundingClientRect === 'function') {
    const rect = evt.currentTarget.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      return {
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
      };
    }
  }

  const pt = source as SpotlightOrigin;
  if (typeof pt.x === 'number' && typeof pt.y === 'number') {
    return pt;
  }

  return fallback;
}

/**
 * Dramatic radial Spotlight / Circular Reveal transition overlay.
 *
 * Matches the SaaS circular reveal effect:
 * - Expands radially from `(x, y)` using `clip-path: circle(...)` & native View Transitions
 * - Shows a dark vignette outside the reveal circle during transition
 * - Never blocks pointer/keyboard navigation (`pointer-events: none`)
 * - Automatically removes its overlay once finished
 */
export const SpotlightProvider: React.FC<{
  children: React.ReactNode;
  forceAnimate?: boolean;
}> = ({ children, forceAnimate = false }) => {
  const prefersReducedMotion = useReducedMotion();
  const [spotlight, setSpotlight] = useState<ActiveSpotlight | null>(null);
  const idCounterRef = useRef(0);
  const cleanupTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (cleanupTimerRef.current !== null) {
      window.clearTimeout(cleanupTimerRef.current);
      cleanupTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearTimers(), [clearTimers]);

  const triggerSpotlight = useCallback(
    ({ origin, onReveal, durationMs = MOTION_DURATIONS.spotlightMs }: TriggerSpotlightOptions) => {
      const skip = Boolean(prefersReducedMotion) || (!forceAnimate && isTestEnvironment());
      if (skip || typeof window === 'undefined' || typeof document === 'undefined') {
        onReveal?.();
        return;
      }

      clearTimers();

      const pt = resolveSpotlightOrigin(origin);
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const maxRadius = Math.ceil(
        Math.hypot(Math.max(pt.x, vw - pt.x), Math.max(pt.y, vh - pt.y))
      );

      const id = ++idCounterRef.current;
      const docWithVt = document as Document & {
        startViewTransition?: (cb: () => void) => {
          ready: Promise<void>;
          finished: Promise<void>;
        };
      };

      let usedViewTransition = false;
      if (typeof docWithVt.startViewTransition === 'function') {
        try {
          usedViewTransition = true;
          document.documentElement.classList.add('spotlight-vt-active');
          const vt = docWithVt.startViewTransition(() => {
            onReveal?.();
          });

          vt.ready
            .then(() => {
              document.documentElement.animate(
                {
                  clipPath: [
                    `circle(0px at ${pt.x}px ${pt.y}px)`,
                    `circle(${maxRadius}px at ${pt.x}px ${pt.y}px)`,
                  ],
                },
                {
                  duration: durationMs,
                  easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
                  pseudoElement: '::view-transition-new(root)',
                }
              );
            })
            .catch(() => {
              // Ignore aborted transitions
            });

          vt.finished.finally(() => {
            document.documentElement.classList.remove('spotlight-vt-active');
          });
        } catch {
          usedViewTransition = false;
          document.documentElement.classList.remove('spotlight-vt-active');
          onReveal?.();
        }
      } else {
        onReveal?.();
      }

      setSpotlight({
        id,
        x: pt.x,
        y: pt.y,
        maxRadius,
        durationMs,
        usedViewTransition,
      });

      cleanupTimerRef.current = window.setTimeout(() => {
        setSpotlight(prev => (prev?.id === id ? null : prev));
      }, durationMs + 40);
    },
    [clearTimers, forceAnimate, prefersReducedMotion]
  );

  const value = useMemo<SpotlightContextValue>(
    () => ({
      triggerSpotlight,
      isAnimating: spotlight !== null,
    }),
    [spotlight, triggerSpotlight]
  );

  const overlay =
    typeof document !== 'undefined' && spotlight
      ? createPortal(
          <SpotlightOverlay spotlight={spotlight} />,
          document.body
        )
      : null;

  return (
    <SpotlightContext.Provider value={value}>
      {children}
      {overlay}
    </SpotlightContext.Provider>
  );
};

const SpotlightOverlay: React.FC<{ spotlight: ActiveSpotlight }> = ({ spotlight }) => {
  const maskId = `spotlight-mask-${spotlight.id}`;
  const durationSec = spotlight.durationMs / 1000;

  return (
    <AnimatePresence>
      <div
        key={spotlight.id}
        data-spotlight-overlay="true"
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-[9998] overflow-hidden"
      >
        {/* Dark scrim outside the expanding circular reveal area */}
        <svg className="h-full w-full" preserveAspectRatio="none">
          <defs>
            <mask id={maskId}>
              <rect width="100%" height="100%" fill="white" />
              <motion.circle
                cx={spotlight.x}
                cy={spotlight.y}
                fill="black"
                initial={{ r: 0 }}
                animate={{ r: spotlight.maxRadius }}
                transition={{ duration: durationSec, ease: EASE_OUT_EXPO }}
              />
            </mask>
          </defs>
          <motion.rect
            width="100%"
            height="100%"
            fill="rgba(4, 12, 18, 0.56)"
            mask={`url(#${maskId})`}
            initial={{ opacity: 0.92 }}
            animate={{ opacity: 0 }}
            transition={{ duration: durationSec, ease: EASE_OUT_EXPO }}
          />
          {/* Subtle luminous spotlight edge ring */}
          <motion.circle
            cx={spotlight.x}
            cy={spotlight.y}
            fill="none"
            stroke="rgba(42, 161, 143, 0.42)"
            strokeWidth="2.5"
            initial={{ r: 0, opacity: 0.9 }}
            animate={{ r: spotlight.maxRadius, opacity: 0 }}
            transition={{ duration: durationSec, ease: EASE_OUT_EXPO }}
          />
        </svg>

        {/* Fallback radial clip reveal shimmer when View Transitions API is unavailable */}
        {!spotlight.usedViewTransition && (
          <motion.div
            className="absolute inset-0 bg-brand-500/[0.04]"
            initial={{
              clipPath: `circle(0px at ${spotlight.x}px ${spotlight.y}px)`,
              opacity: 1,
            }}
            animate={{
              clipPath: `circle(${spotlight.maxRadius}px at ${spotlight.x}px ${spotlight.y}px)`,
              opacity: 0,
            }}
            transition={{ duration: durationSec, ease: EASE_OUT_EXPO }}
          />
        )}
      </div>
    </AnimatePresence>
  );
};
