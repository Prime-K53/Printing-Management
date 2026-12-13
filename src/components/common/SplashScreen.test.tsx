import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import {
  SPLASH_DURATION_MS,
  SPLASH_EXIT_MS,
  SPLASH_REDUCED_MOTION_MS,
  SplashScreen,
} from './SplashScreen';

const HOLD_MS = SPLASH_DURATION_MS - SPLASH_EXIT_MS;

function stubReducedMotion(matches: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: matches && query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

describe('SplashScreen', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    stubReducedMotion(false);
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('renders the brand presentation in the visible state', () => {
    render(<SplashScreen onFinished={vi.fn()} />);
    const splash = screen.getByRole('status', {
      name: 'Printing Management System is loading',
    });
    expect(splash).toHaveAttribute('data-state', 'visible');
    expect(splash).toHaveTextContent('PM');
    expect(splash).toHaveTextContent('Printing Management System');
    expect(screen.getByRole('progressbar', { name: 'Loading workspace' })).toBeInTheDocument();
  });

  it('holds for the full duration, exits, then finishes exactly once', () => {
    const onFinished = vi.fn();
    render(<SplashScreen onFinished={onFinished} />);
    const splash = screen.getByRole('status');

    act(() => {
      vi.advanceTimersByTime(HOLD_MS - 1);
    });
    expect(splash).toHaveAttribute('data-state', 'visible');
    expect(onFinished).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(splash).toHaveAttribute('data-state', 'exiting');
    expect(onFinished).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(SPLASH_EXIT_MS);
    });
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it('skips to the exit transition on click', () => {
    const onFinished = vi.fn();
    render(<SplashScreen onFinished={onFinished} />);
    const splash = screen.getByRole('status');

    fireEvent.click(splash);
    expect(splash).toHaveAttribute('data-state', 'exiting');
    expect(onFinished).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(SPLASH_EXIT_MS);
    });
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it('shortens the splash for reduced-motion users', () => {
    stubReducedMotion(true);
    const onFinished = vi.fn();
    render(<SplashScreen onFinished={onFinished} />);
    const splash = screen.getByRole('status');

    act(() => {
      vi.advanceTimersByTime(SPLASH_REDUCED_MOTION_MS - 1);
    });
    expect(splash).toHaveAttribute('data-state', 'exiting');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onFinished).toHaveBeenCalledTimes(1);
  });
});
