import React from 'react';

const RETRY_DELAYS_MS = [250, 750];
const RELOAD_COOLDOWN_MS = 15_000;
const RELOAD_STORAGE_KEY = 'pms:chunk-reload-ts';

export function isDynamicImportError(error: unknown): boolean {
  if (!error) return false;
  const msg =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'string'
        ? error
        : String(error);
  return /failed to fetch dynamically imported module|importing a module script failed|loading chunk|loading css chunk|error loading dynamically imported module|unable to preload css/i.test(
    msg
  );
}

export function isReactHookMismatchError(error: unknown): boolean {
  if (!error) return false;
  const msg =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'string'
        ? error
        : String(error);
  return /invalid hook call|cannot read properties of null \(reading '(?:useState|useEffect|useContext|useMemo|useCallback|useRef|useReducer)'\)/i.test(
    msg
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function canAttemptReload(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.sessionStorage.getItem(RELOAD_STORAGE_KEY);
    const last = raw ? Number(raw) : 0;
    if (Number.isFinite(last) && Date.now() - last < RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(RELOAD_STORAGE_KEY, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

export async function importWithRetry<T>(
  importer: () => Promise<T>,
  delaysMs: number[] = RETRY_DELAYS_MS
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= delaysMs.length; attempt++) {
    try {
      return await importer();
    } catch (err) {
      lastError = err;
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (!isOnline || !isDynamicImportError(err) || attempt === delaysMs.length) {
        break;
      }
      await sleep(delaysMs[attempt]);
    }
  }
  throw lastError;
}

export interface LazyWithRetryOptions {
  /** Whether to reload the page once if all retry attempts fail on a chunk load error (default: true). */
  reloadOnFailure?: boolean;
}

export type PreloadableComponent<T extends React.ComponentType<any>> = React.FC<
  React.ComponentProps<T>
> & {
  preload: () => Promise<void>;
  isPreloaded: () => boolean;
};

/**
 * Drop-in replacement for React.lazy that retries transient dynamic-import
 * failures (e.g., server restarts, proxy hiccups, or updated asset hashes),
 * supports `.preload()` for hover/idle route prefetching, and renders
 * synchronously once resolved so preloaded views never flash a Suspense fallback.
 */
export function lazyWithRetry<T extends React.ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  options: LazyWithRetryOptions = {}
): PreloadableComponent<T> {
  const { reloadOnFailure = true } = options;

  let resolvedModule: { default: T } | null = null;
  let inflightPromise: Promise<{ default: T }> | null = null;

  const loadModule = (): Promise<{ default: T }> => {
    if (resolvedModule) {
      return Promise.resolve(resolvedModule);
    }
    if (!inflightPromise) {
      inflightPromise = importWithRetry(importer)
        .then(mod => {
          resolvedModule = mod;
          return mod;
        })
        .catch(err => {
          inflightPromise = null;
          throw err;
        });
    }
    return inflightPromise;
  };

  const makeLazy = (): React.LazyExoticComponent<T> =>
    React.lazy(async () => {
      try {
        return await loadModule();
      } catch (err) {
        currentLazy = makeLazy();
        if (
          reloadOnFailure &&
          isDynamicImportError(err) &&
          typeof navigator !== 'undefined' &&
          navigator.onLine !== false &&
          canAttemptReload()
        ) {
          window.location.reload();
          return new Promise<never>(() => {});
        }
        throw err;
      }
    });

  let currentLazy = makeLazy();

  const LazyComponent: React.FC<React.ComponentProps<T>> = props => {
    if (resolvedModule) {
      const Resolved = resolvedModule.default as React.ComponentType<React.ComponentProps<T>>;
      return React.createElement(Resolved, props);
    }
    const Comp = currentLazy as unknown as React.ComponentType<React.ComponentProps<T>>;
    return React.createElement(Comp, props);
  };

  const preloadable = LazyComponent as PreloadableComponent<T>;
  preloadable.preload = async () => {
    if (resolvedModule) return;
    try {
      await loadModule();
    } catch {
      // Preload failures are non-fatal; interactive navigation will surface/retry via ErrorBoundary.
    }
  };
  preloadable.isPreloaded = () => resolvedModule !== null;

  return preloadable;
}
