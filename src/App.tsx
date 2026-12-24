import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { motion, MotionConfig, useReducedMotion } from 'motion/react';
import { SpotlightProvider } from './components/animation';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AuthPortal } from './components/auth/AuthPortal';
import { PublicContractSigningPage } from './components/contracts/PublicContractSigningPage';
import { PublicCataloguePage } from './components/portal/PublicCataloguePage';
import { CustomerPortalPage } from './components/portal/CustomerPortalPage';
import { AppDialogHost } from './design-system';
import { InstallAppPrompt } from './pwa/InstallAppPrompt';
import {
  APP_SPLASH_HOLD_MS,
  APP_SPLASH_WORKSPACE_MIN_HOLD_MS,
  AppSplashScreen,
} from './components/layout/AppSplashScreen';
import { WORKSPACE_READY_EVENT } from './services/workspaceEvents';
import {
  canAttemptReload,
  isDynamicImportError,
  isReactHookMismatchError,
  lazyWithRetry,
} from './utils/lazyWithRetry';

// Split the entire authenticated workspace (AccountingContext, header, sidebar,
// global modals, and PDF renderer) out of the unauthenticated initial shell.
const AuthenticatedShell = lazyWithRetry(() => import('./components/layout/AuthenticatedShell'));

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null; retryCount: number }
> {
  state = { error: null as Error | null, retryCount: 0 };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[UI Error Boundary]', error, info.componentStack);
    if (
      (isDynamicImportError(error) || isReactHookMismatchError(error)) &&
      typeof navigator !== 'undefined' &&
      navigator.onLine !== false &&
      canAttemptReload()
    ) {
      window.location.reload();
    }
  }

  render() {
    if (this.state.error) {
      const chunkError =
        isDynamicImportError(this.state.error) || isReactHookMismatchError(this.state.error);
      return (
        <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6 dark:bg-slate-900">
          <div className="w-full max-w-md overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-pop dark:border-white/10 dark:bg-slate-900">
            <div className="h-1.5 w-full bg-gradient-to-r from-rose-500 via-rose-400 to-amber-400" />
            <div className="space-y-4 p-7">
              <span className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-rose-50 text-rose-600 dark:bg-rose-500/10 dark:text-rose-400">
                <AlertTriangle className="h-5 w-5" />
              </span>
              <div className="space-y-1.5">
                <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
                  {chunkError ? 'Workspace update needed' : 'This screen could not be displayed'}
                </h1>
                <p className="text-body leading-relaxed text-slate-500 dark:text-slate-400">
                  {chunkError
                    ? 'A workspace module could not be loaded—often due to a brief connection drop or an updated version of the app. Retry or reload to continue.'
                    : 'The interface hit an unexpected rendering error. Your server data was not changed. Retry or reload to continue.'}
                </p>
              </div>
              <pre className="max-h-32 overflow-auto rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-2xs leading-relaxed whitespace-pre-wrap text-rose-700 dark:border-white/10 dark:bg-slate-950 dark:text-rose-300">
                {this.state.error.message}
              </pre>
              <div className="flex flex-col gap-2 sm:flex-row">
                <button
                  type="button"
                  onClick={() =>
                    this.setState(prev => ({ error: null, retryCount: prev.retryCount + 1 }))
                  }
                  className="btn btn-secondary flex-1"
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  Try again
                </button>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="btn btn-primary flex-1"
                >
                  Reload workspace
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
    return <React.Fragment key={this.state.retryCount}>{this.props.children}</React.Fragment>;
  }
}

const ShellLoadingSpinner: React.FC<{ message: string }> = ({ message }) => (
  <div
    role="status"
    aria-busy="true"
    className="flex h-screen flex-col items-center justify-center gap-4 bg-slate-50 text-slate-500 dark:bg-slate-900 dark:text-slate-400"
  >
    <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white shadow-card dark:bg-slate-900">
      <Loader2 className="h-5 w-5 animate-spin text-brand-600 dark:text-brand-400" />
    </span>
    <p className="text-xs font-semibold tracking-wide">{message}</p>
  </div>
);

/**
 * Failsafe for the splash gate: if the workspace-ready signal never arrives
 * (e.g. the initial view is replaced by its error boundary before its load
 * settles, or is permission-denied), exit the splash anyway so the workspace
 * — including its own error/denied states — is never trapped behind the
 * branded overlay. Skip / Escape remain available throughout.
 */
const WORKSPACE_READY_FAILSAFE_MS = 15_000;

/**
 * Behind-splash fallback for the lazy shell chunk. Normally invisible (the
 * opaque splash overlay covers the screen until the dashboard is ready);
 * it only shows if the user explicitly skips the splash mid-load, so it is a
 * neutral skeleton with no spinner text.
 */
const WorkspaceLoadingFallback: React.FC = () => (
  <div className="p-6 sm:p-8" role="status" aria-busy="true" aria-label="Loading workspace">
    <div className="skeleton h-9 w-72 max-w-full" />
    <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <div className="skeleton h-36 rounded-2xl" />
      <div className="skeleton h-36 rounded-2xl" />
      <div className="skeleton h-36 rounded-2xl" />
    </div>
    <div className="skeleton mt-4 h-56 w-full rounded-2xl" />
  </div>
);

/**
 * Splash gate + workspace switch, inside `AuthProvider` so dismissal can be
 * driven by real load state instead of a fixed timer:
 *
 * - Boot: the splash shows while the session is being verified, then through
 *   the usual branded minimum hold before revealing the sign-in screen.
 * - Returning session: the same splash instance continues into the workspace
 *   phase and stays up until the dashboard's initial load completes
 *   (`WORKSPACE_READY_EVENT` from DashboardView / the shell entry route).
 * - Fresh sign-in: once the login screen has been shown, signing in re-arms
 *   the splash over the mounting workspace; it exits when the dashboard
 *   load completes — replacing the old bare "Loading ERP workspace..."
 *   spinner that sat between sign-in and the dashboard.
 */
const AuthenticatedWorkspace: React.FC = () => {
  const { loading: authLoading, authenticated } = useAuth();
  const prefersReducedMotion = useReducedMotion();
  const [dashboardReady, setDashboardReady] = useState(false);
  const [splashVisible, setSplashVisible] = useState(true);
  const [revealed, setRevealed] = useState(false);
  const wasAuthenticatedRef = useRef(false);
  const hasSeenUnauthenticatedRef = useRef(false);

  // The initially shown workspace view signals when its load has settled.
  useEffect(() => {
    const onWorkspaceReady = () => setDashboardReady(true);
    window.addEventListener(WORKSPACE_READY_EVENT, onWorkspaceReady);
    return () => window.removeEventListener(WORKSPACE_READY_EVENT, onWorkspaceReady);
  }, []);

  // Per-session splash lifecycle. `hasSeenUnauthenticated` distinguishes an
  // interactive sign-in (the login screen was shown: re-arm the splash for
  // the workspace load) from a returning session resolving straight to
  // authenticated (the boot splash simply continues — and stays gone if the
  // user skipped it while the session was verifying).
  useEffect(() => {
    if (!authLoading && !authenticated) {
      hasSeenUnauthenticatedRef.current = true;
    }
    if (authenticated && !wasAuthenticatedRef.current) {
      wasAuthenticatedRef.current = true;
      setDashboardReady(false);
      if (hasSeenUnauthenticatedRef.current) {
        setSplashVisible(true);
        setRevealed(false);
      }
    } else if (!authenticated && wasAuthenticatedRef.current) {
      wasAuthenticatedRef.current = false;
      setDashboardReady(false);
      setSplashVisible(false);
    }
  }, [authLoading, authenticated]);

  // Failsafe: never trap the workspace behind the splash.
  useEffect(() => {
    if (!authenticated || dashboardReady) return;
    const timer = window.setTimeout(
      () => setDashboardReady(true),
      WORKSPACE_READY_FAILSAFE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [authenticated, dashboardReady]);

  const handleRevealStart = useCallback(() => {
    setRevealed(true);
  }, []);

  const handleSplashComplete = useCallback(() => {
    setSplashVisible(false);
  }, []);

  const splashReady = !authLoading && (!authenticated || dashboardReady);
  const splashMinimumHoldMs = authenticated
    ? APP_SPLASH_WORKSPACE_MIN_HOLD_MS
    : APP_SPLASH_HOLD_MS;

  return (
    <>
      {splashVisible && (
        <AppSplashScreen
          ready={splashReady}
          minimumHoldMs={splashMinimumHoldMs}
          onRevealStart={handleRevealStart}
          onComplete={handleSplashComplete}
        />
      )}
      <motion.div
        initial={
          prefersReducedMotion ? { opacity: 1 } : { opacity: 0.94, scale: 0.988 }
        }
        animate={
          revealed || prefersReducedMotion
            ? { opacity: 1, scale: 1 }
            : { opacity: 0.94, scale: 0.988 }
        }
        transition={{ duration: 0.52, ease: [0.16, 1, 0.3, 1] }}
        className="min-h-screen"
      >
        {authLoading ? (
          <ShellLoadingSpinner message="Verifying session and company access..." />
        ) : !authenticated ? (
          <AuthPortal />
        ) : (
          <Suspense fallback={<WorkspaceLoadingFallback />}>
            <AuthenticatedShell />
          </Suspense>
        )}
      </motion.div>
    </>
  );
};

export default function App() {
  const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
  const signMatch = pathname.match(/^\/sign\/contract\/([^/]+)\/?$/);
  if (signMatch) {
    return (
      <AppErrorBoundary>
        <PublicContractSigningPage token={decodeURIComponent(signMatch[1])} />
      </AppErrorBoundary>
    );
  }
  if (/^\/catalogue\/?$/.test(pathname)) {
    return (
      <AppErrorBoundary>
        <PublicCataloguePage />
      </AppErrorBoundary>
    );
  }
  if (/^\/portal\/?$/.test(pathname)) {
    return (
      <AppErrorBoundary>
        <CustomerPortalPage />
      </AppErrorBoundary>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <SpotlightProvider>
        <AppErrorBoundary>
          <AuthProvider>
            <AuthenticatedWorkspace />
          </AuthProvider>
          <InstallAppPrompt />
          <AppDialogHost />
        </AppErrorBoundary>
      </SpotlightProvider>
    </MotionConfig>
  );
}
