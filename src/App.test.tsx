import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import App from './App';
import {
  APP_SPLASH_COMPLETE_MS,
  APP_SPLASH_EXIT_MS,
  APP_SPLASH_HOLD_MS,
} from './components/layout/AppSplashScreen';
import { WORKSPACE_READY_EVENT } from './services/workspaceEvents';

// Mutable auth state stood in for the real AuthContext: tests flip it and
// rerender to simulate session verification resolving / a fresh sign-in.
const authState = vi.hoisted(() => ({ loading: true, authenticated: false }));

// motion/react captures requestAnimationFrame at module load, and Vitest's
// fake timers cannot drive its frameloop — real AnimatePresence exits would
// never complete in this suite. The gate's timing is entirely setTimeout
// driven (minimum holds, completion sweep, failsafe), so stub AnimatePresence
// to report exit completion as soon as its child is removed, which is the
// only behavior the gate depends on. useReducedMotion is pinned to false so
// the documented non-reduced durations apply.
vi.mock('motion/react', async importOriginal => {
  const orig = await importOriginal<typeof import('motion/react')>();
  const React = await import('react');

  const AnimatePresenceMock = ({
    children,
    onExitComplete,
  }: {
    children?: React.ReactNode;
    onExitComplete?: () => void;
  }) => {
    const hadChildrenRef = React.useRef(false);
    // toArray drops boolean/null children (`{visible && <.../>}` is `false`
    // when hidden), unlike Children.count which counts the boolean slot.
    const hasChildren = React.Children.toArray(children).length > 0;
    React.useEffect(() => {
      if (hadChildrenRef.current && !hasChildren) {
        onExitComplete?.();
      }
      hadChildrenRef.current = hasChildren;
    }, [hasChildren, onExitComplete]);
    return React.createElement(React.Fragment, null, children);
  };

  return { ...orig, AnimatePresence: AnimatePresenceMock, useReducedMotion: () => false };
});

vi.mock('./context/AuthContext', async () => {
  const React = await import('react');
  return {
    AuthProvider: ({ children }: { children: React.ReactNode }) =>
      React.createElement(React.Fragment, null, children),
    useAuth: () => authState,
  };
});

vi.mock('./components/auth/AuthPortal', async () => {
  const React = await import('react');
  return {
    AuthPortal: () => React.createElement('div', null, 'Sign-in screen'),
  };
});

vi.mock('./components/layout/AuthenticatedShell', async () => {
  const React = await import('react');
  return {
    default: () => React.createElement('div', null, 'Workspace shell'),
  };
});

vi.mock('./pwa/InstallAppPrompt', async () => ({
  InstallAppPrompt: () => null,
}));

vi.mock('./design-system', async () => ({
  AppDialogHost: () => null,
}));

const SPLASH_STATUS = { name: 'Prime ERP System is loading' } as const;
/** Boot splash total: minimum hold + completion sweep + exit transition, plus slack. */
const BOOT_SPLASH_TOTAL_MS =
  APP_SPLASH_HOLD_MS + APP_SPLASH_COMPLETE_MS + APP_SPLASH_EXIT_MS + 500;
/** Splash exit after the workspace-ready signal: completion sweep + exit, plus slack. */
const READY_EXIT_MS = APP_SPLASH_COMPLETE_MS + APP_SPLASH_EXIT_MS + 300;

function expectSplashVisible() {
  expect(screen.getByRole('status', SPLASH_STATUS)).toBeInTheDocument();
}

function expectSplashGone() {
  expect(screen.queryByRole('status', SPLASH_STATUS)).not.toBeInTheDocument();
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

async function flushLazyImport() {
  await act(async () => {});
}

function dispatchWorkspaceReady() {
  act(() => {
    window.dispatchEvent(new Event(WORKSPACE_READY_EVENT));
  });
}

/** Resolve the boot session check as unauthenticated and let the boot splash exit. */
async function bootToSignIn(rerender: (ui: React.ReactElement) => void) {
  authState.loading = false;
  authState.authenticated = false;
  rerender(<App />);
  advance(BOOT_SPLASH_TOTAL_MS);
  await flushLazyImport();
  expectSplashGone();
  expect(screen.getByText('Sign-in screen')).toBeInTheDocument();
}

describe('App splash gate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    authState.loading = true;
    authState.authenticated = false;
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('boot: keeps the brand minimum hold, then reveals the sign-in screen', async () => {
    const { rerender } = render(<App />);
    expectSplashVisible();

    authState.loading = false;
    rerender(<App />);

    // Auth resolved almost immediately, but the boot minimum hold still applies.
    advance(1000);
    expectSplashVisible();

    advance(BOOT_SPLASH_TOTAL_MS);
    await flushLazyImport();
    expectSplashGone();
    expect(screen.getByText('Sign-in screen')).toBeInTheDocument();
    expect(screen.queryByText('Workspace shell')).not.toBeInTheDocument();
  });

  it('fresh sign-in: splash covers the workspace load (no ERP spinner) and exits only on workspace-ready', async () => {
    const { rerender } = render(<App />);
    await bootToSignIn(rerender);

    // Interactive sign-in: authenticated flips true.
    authState.authenticated = true;
    rerender(<App />);
    await flushLazyImport();

    // The splash is back over the mounting workspace...
    expectSplashVisible();
    expect(screen.getByText('Workspace shell')).toBeInTheDocument();
    expect(screen.queryByText('Sign-in screen')).not.toBeInTheDocument();
    // ...and the old bare spinner text is gone entirely.
    expect(screen.queryByText(/Loading ERP workspace/)).not.toBeInTheDocument();

    // Not timer-driven in the workspace phase: far past the old boot total,
    // the splash is still up because the dashboard load has not completed.
    advance(10_000);
    expectSplashVisible();
    expect(screen.queryByText(/Loading ERP workspace/)).not.toBeInTheDocument();

    // Dashboard initial load completes -> splash sweeps out.
    dispatchWorkspaceReady();
    advance(READY_EXIT_MS);
    expectSplashGone();
    expect(screen.getByText('Workspace shell')).toBeInTheDocument();
  });

  it('returning session: boot splash continues past the old fixed timer until workspace-ready', async () => {
    const { rerender } = render(<App />);
    expectSplashVisible();

    // Session resolves straight to authenticated (no login screen shown).
    authState.loading = false;
    authState.authenticated = true;
    rerender(<App />);
    await flushLazyImport();
    expect(screen.getByText('Workspace shell')).toBeInTheDocument();

    // Past the old 2.6s boot total with no ready signal: still on the splash.
    advance(5000);
    expectSplashVisible();

    dispatchWorkspaceReady();
    advance(READY_EXIT_MS);
    expectSplashGone();
    expect(screen.getByText('Workspace shell')).toBeInTheDocument();
  });

  it('Skip during the workspace load dismisses the splash and it stays gone', async () => {
    const { rerender } = render(<App />);
    await bootToSignIn(rerender);

    authState.authenticated = true;
    rerender(<App />);
    await flushLazyImport();
    expectSplashVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Skip loading screen' }));
    advance(APP_SPLASH_EXIT_MS + 300);
    expectSplashGone();

    // A late ready signal must not resurrect the splash.
    dispatchWorkspaceReady();
    advance(2000);
    expectSplashGone();
    expect(screen.getByText('Workspace shell')).toBeInTheDocument();
  });
});
