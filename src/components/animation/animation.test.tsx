import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AnimatedCard,
  AnimatedCounter,
  AnimatedHorizontalBar,
  AnimatedSvgArea,
  AnimatedSvgBar,
  AnimatedSvgPath,
  PageTransition,
  SpotlightProvider,
  useSpotlight,
} from './index';

describe('Prime ERP shared animation system', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.documentElement.classList.remove('spotlight-vt-active');
  });

  describe('AnimatedCounter', () => {
    it('animates from 0 to authoritative target value and terminates at the exact target', () => {
      const { container } = render(
        <AnimatedCounter
          value={227573}
          durationMs={500}
          forceAnimate
          formatter={v => `K${Math.round(v).toLocaleString('en-US')}`}
        />
      );

      expect(container.textContent).toBe('K0');

      act(() => {
        vi.advanceTimersByTime(650);
      });

      expect(container.textContent).toBe('K227,573');
    });

    it('smoothly updates when target value changes via filters without resetting to 0', () => {
      const { container, rerender } = render(
        <AnimatedCounter
          value={1000}
          durationMs={300}
          forceAnimate
          formatter={v => Math.round(v).toString()}
        />
      );

      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(container.textContent).toBe('1000');

      rerender(
        <AnimatedCounter
          value={2500}
          durationMs={300}
          forceAnimate
          formatter={v => Math.round(v).toString()}
        />
      );

      // Should interpolate forward from 1000, not reset back to 0
      act(() => {
        vi.advanceTimersByTime(80);
      });
      expect(Number(container.textContent)).toBeGreaterThanOrEqual(1000);

      act(() => {
        vi.advanceTimersByTime(350);
      });
      expect(container.textContent).toBe('2500');
    });

    it('renders authoritative value immediately in test environment by default', () => {
      const { container } = render(
        <AnimatedCounter value={42500} formatter={v => `K${Math.round(v)}`} />
      );
      expect(container.textContent).toBe('K42500');
    });
  });

  describe('PageTransition', () => {
    it('renders current module view and updates viewKey cleanly', () => {
      const { rerender } = render(
        <PageTransition viewKey="dashboard">
          <div>Dashboard Panel</div>
        </PageTransition>
      );

      expect(screen.getByText('Dashboard Panel')).toBeInTheDocument();
      expect(document.querySelector('[data-page-transition="dashboard"]')).toBeInTheDocument();

      rerender(
        <PageTransition viewKey="reports">
          <div>Reports Panel</div>
        </PageTransition>
      );

      expect(screen.getByText('Reports Panel')).toBeInTheDocument();
      expect(document.querySelector('[data-page-transition="reports"]')).toBeInTheDocument();
    });
  });

  describe('AnimatedCard & AnimatedChart primitives', () => {
    it('renders card content and SVG/horizontal bar chart elements cleanly', () => {
      const { container } = render(
        <AnimatedCard index={2} interactive forceAnimate>
          <div>KPI Content</div>
          <svg viewBox="0 0 100 40">
            <AnimatedSvgArea d="M0,40 L100,0 L100,40 Z" fill="rgba(0,0,0,0.1)" forceAnimate />
            <AnimatedSvgPath d="M0,40 L100,0" stroke="currentColor" data-series="rev" forceAnimate />
            <AnimatedSvgBar x={10} y={10} width={12} height={30} index={0} forceAnimate />
          </svg>
          <AnimatedHorizontalBar percent={68} index={1} forceAnimate className="bar-fill" />
        </AnimatedCard>
      );

      expect(screen.getByText('KPI Content')).toBeInTheDocument();
      expect(container.querySelector('path[data-series="rev"]')).toBeInTheDocument();
      expect(container.querySelector('rect')).toBeInTheDocument();
      const fill = container.querySelector('.bar-fill') as HTMLElement | null;
      expect(fill).toBeInTheDocument();
      expect(fill?.style.width).toBe('68%');
    });
  });

  describe('SpotlightProvider', () => {
    it('runs onReveal, displays non-blocking overlay, and removes overlay on completion', () => {
      const revealSpy = vi.fn();

      const TriggerButton: React.FC = () => {
        const { triggerSpotlight } = useSpotlight();
        return (
          <button
            type="button"
            onClick={e =>
              triggerSpotlight({
                origin: e,
                durationMs: 700,
                onReveal: revealSpy,
              })
            }
          >
            Toggle Theme
          </button>
        );
      };

      render(
        <SpotlightProvider forceAnimate>
          <TriggerButton />
        </SpotlightProvider>
      );

      const btn = screen.getByRole('button', { name: 'Toggle Theme' });
      fireEvent.click(btn, { clientX: 980, clientY: 28 });

      expect(revealSpy).toHaveBeenCalledTimes(1);
      const overlay = document.querySelector('[data-spotlight-overlay="true"]');
      expect(overlay).toBeInTheDocument();
      expect(overlay?.className).toContain('pointer-events-none');

      act(() => {
        vi.advanceTimersByTime(800);
      });

      expect(document.querySelector('[data-spotlight-overlay="true"]')).not.toBeInTheDocument();
    });
  });
});
