import React, { Suspense, useCallback, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AuthPortal } from './components/auth/AuthPortal';
import { AppDialogHost } from './design-system';
import { InstallAppPrompt } from './pwa/InstallAppPrompt';
import { AppSplashScreen } from './components/layout/AppSplashScreen';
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

const AuthenticatedWorkspace: React.FC = () => {
  const { loading, authenticated } = useAuth();

  if (loading) {
    return <ShellLoadingSpinner message="Verifying session and company access..." />;
  }

  if (!authenticated) {
    return <AuthPortal />;
  }

  return (
    <Suspense fallback={<ShellLoadingSpinner message="Loading ERP workspace..." />}>
      <AuthenticatedShell />
    </Suspense>
  );
};

export default function App() {
  const prefersReducedMotion = useReducedMotion();
  const [revealed, setRevealed] = useState(false);

  const handleRevealStart = useCallback(() => {
    setRevealed(true);
  }, []);

  return (
    <AppErrorBoundary>
      <AppSplashScreen onRevealStart={handleRevealStart} />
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
        <AuthProvider>
          <AuthenticatedWorkspace />
        </AuthProvider>
      </motion.div>
      <InstallAppPrompt />
      <AppDialogHost />
    </AppErrorBoundary>
  );
}
