import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import {
  APP_SPLASH_COMPLETE_MS,
  APP_SPLASH_HOLD_MS,
  APP_SPLASH_REDUCED_HOLD_MS,
  APP_SPLASH_TOTAL_MS,
  AppSplashScreen,
} from './AppSplashScreen';

// motion caches its matchMedia listener on first mount, so per-test
// matchMedia stubs cannot flip useReducedMotion. Drive it via a mock instead.
const reducedMotion = vi.hoisted(() => ({ value: false }));

vi.mock('motion/react', async importOriginal => {
  const orig = await importOriginal<typeof import('motion/react')>();
  return { ...orig, useReducedMotion: () => reducedMotion.value };
});

describe('AppSplashScreen', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reducedMotion.value = false;
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  it('renders the brand lockup with a determinate progressbar', () => {
    render(<AppSplashScreen onRevealStart={vi.fn()} />);

    expect(
      screen.getByRole('status', { name: 'Prime ERP System is loading' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Prime ERP System' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Powered by AI/i)).toBeInTheDocument();

    const progressbar = screen.getByRole('progressbar', { name: 'Loading workspace' });
    expect(progressbar).toHaveAttribute('aria-valuemin', '0');
    expect(progressbar).toHaveAttribute('aria-valuemax', '100');
    expect(progressbar).toHaveAttribute('aria-valuenow', '0');
    expect(screen.getByText('Preparing your workspace')).toBeInTheDocument();
  });

  it('dismisses exactly once via the Skip button', () => {
    const onRevealStart = vi.fn();
    render(<AppSplashScreen onRevealStart={onRevealStart} />);

    const skip = screen.getByRole('button', { name: 'Skip loading screen' });
    fireEvent.click(skip);
    expect(onRevealStart).toHaveBeenCalledTimes(1);

    // The exiting splash stays mounted during its exit transition; a second
    // activation must not fire the reveal callback again.
    fireEvent.click(skip);
    expect(onRevealStart).toHaveBeenCalledTimes(1);
  });

  it('dismisses on Escape but does not hijack Enter or Space', () => {
    const onRevealStart = vi.fn();
    render(<AppSplashScreen onRevealStart={onRevealStart} />);

    fireEvent.keyDown(window, { key: 'Enter' });
    fireEvent.keyDown(window, { key: ' ' });
    expect(onRevealStart).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onRevealStart).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onRevealStart).toHaveBeenCalledTimes(1);
  });

  it('auto-dismisses after the hold duration', () => {
    const onRevealStart = vi.fn();
    render(<AppSplashScreen onRevealStart={onRevealStart} />);

    act(() => {
      vi.advanceTimersByTime(APP_SPLASH_HOLD_MS - 1);
    });
    expect(onRevealStart).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onRevealStart).toHaveBeenCalledTimes(1);
  });

  it('controlled mode: does not auto-dismiss while not ready, even past the hold', () => {
    const onRevealStart = vi.fn();
    render(<AppSplashScreen ready={false} minimumHoldMs={1000} onRevealStart={onRevealStart} />);

    act(() => {
      vi.advanceTimersByTime(APP_SPLASH_TOTAL_MS * 3);
    });
    expect(onRevealStart).not.toHaveBeenCalled();
  });

  it('controlled mode: exits only after ready, the remaining minimum hold, and the completion sweep', () => {
    const onRevealStart = vi.fn();
    const { rerender } = render(
      <AppSplashScreen ready={false} minimumHoldMs={1000} onRevealStart={onRevealStart} />,
    );

    // Ready arrives at 400ms: 600ms of minimum hold remains, then the
    // 250ms completion sweep, so dismissal lands at 1250ms.
    act(() => {
      vi.advanceTimersByTime(400);
    });
    rerender(<AppSplashScreen ready={true} minimumHoldMs={1000} onRevealStart={onRevealStart} />);

    act(() => {
      vi.advanceTimersByTime(600 + APP_SPLASH_COMPLETE_MS - 1);
    });
    expect(onRevealStart).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onRevealStart).toHaveBeenCalledTimes(1);
  });

  it('controlled mode: ready arriving after the minimum hold exits after the completion sweep only', () => {
    const onRevealStart = vi.fn();
    const { rerender } = render(
      <AppSplashScreen ready={false} minimumHoldMs={1000} onRevealStart={onRevealStart} />,
    );

    act(() => {
      vi.advanceTimersByTime(1200);
    });
    rerender(<AppSplashScreen ready={true} minimumHoldMs={1000} onRevealStart={onRevealStart} />);

    act(() => {
      vi.advanceTimersByTime(APP_SPLASH_COMPLETE_MS - 1);
    });
    expect(onRevealStart).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onRevealStart).toHaveBeenCalledTimes(1);
  });

  it('controlled mode: Skip still dismisses immediately while not ready', () => {
    const onRevealStart = vi.fn();
    render(<AppSplashScreen ready={false} minimumHoldMs={1000} onRevealStart={onRevealStart} />);

    fireEvent.click(screen.getByRole('button', { name: 'Skip loading screen' }));
    expect(onRevealStart).toHaveBeenCalledTimes(1);
  });

  it('uses the shortened hold for reduced-motion users', () => {
    reducedMotion.value = true;
    const onRevealStart = vi.fn();
    render(<AppSplashScreen onRevealStart={onRevealStart} />);

    act(() => {
      vi.advanceTimersByTime(APP_SPLASH_REDUCED_HOLD_MS - 1);
    });
    expect(onRevealStart).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onRevealStart).toHaveBeenCalledTimes(1);
  });
});
