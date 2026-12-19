/**
 * Single HTTP transport for the whole client.
 *
 * Every API client in `src/services` funnels through `requestJson` so that
 * cookie handling, JSON parsing, error shaping and session-expiry detection
 * live in exactly one place. Previously each client re-implemented `fetch`,
 * which meant a session expiry surfaced as a generic "Request failed".
 */

/** Fired on the window when the server rejects a request because the session is gone. */
export const SESSION_EXPIRED_EVENT = 'pms:session-expired';

import {
  formatOfflineMutationMessage,
  getMutationScopeFromUrl,
} from '../config/offlinePolicy';

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly code?: string;

  constructor(message: string, status: number, body?: unknown, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    this.code = code;
  }

  /** True when the server rejected the request for lack of a valid session. */
  get isSessionExpired(): boolean {
    return this.status === 401;
  }

  /** True when the caller simply lacks the permission for this action. */
  get isForbidden(): boolean {
    return this.status === 403;
  }

  /** True when the client is offline or hit a network transport failure. */
  get isOffline(): boolean {
    return (
      this.status === 0 ||
      this.code === 'OFFLINE_ONLINE_ONLY' ||
      this.code === 'NETWORK_OFFLINE'
    );
  }
}

function isMutatingMethod(method?: string): boolean {
  const normalized = (method || 'GET').toUpperCase();
  return normalized !== 'GET' && normalized !== 'HEAD' && normalized !== 'OPTIONS';
}

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function offlineErrorFor(url: string, code: 'OFFLINE_ONLINE_ONLY' | 'NETWORK_OFFLINE', cause?: unknown): ApiError {
  const scope = getMutationScopeFromUrl(url);
  return new ApiError(
    formatOfflineMutationMessage(scope.label),
    0,
    {
      code,
      offline: true,
      policy: scope.mode,
      domain: scope.domain,
      ...(cause !== undefined ? { cause: cause instanceof Error ? cause.message : String(cause) } : {}),
    },
    code
  );
}

function notifySessionExpired(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
}

// ─── Session & CSRF (strictly in-memory; never written to Web Storage) ────────
// The server sets a Partitioned HttpOnly cookie on login and also returns a
// signed server session token so cross-origin iframe previews keep working even
// when a browser blocks third-party cookies. Both tokens live only in memory.

let sessionToken: string | null = null;
let csrfToken: string | null = null;
let activeCompanyHeaderId: number | null = null;

const TAB_COMPANY_STORAGE_KEY = 'pms:tab:companyId';

function parsePositiveCompanyId(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function setActiveCompanyHeaderId(companyId: number | null): void {
  const valid = parsePositiveCompanyId(companyId);
  activeCompanyHeaderId = valid;
  if (typeof window !== 'undefined' && typeof sessionStorage !== 'undefined') {
    try {
      if (valid) {
        sessionStorage.setItem(TAB_COMPANY_STORAGE_KEY, String(valid));
      } else {
        sessionStorage.removeItem(TAB_COMPANY_STORAGE_KEY);
      }
    } catch {
      // ignore privacy-mode storage errors
    }
  }
}

export function getActiveCompanyHeaderId(): number | null {
  if (activeCompanyHeaderId) return activeCompanyHeaderId;
  if (typeof window !== 'undefined' && typeof sessionStorage !== 'undefined') {
    try {
      const stored = parsePositiveCompanyId(sessionStorage.getItem(TAB_COMPANY_STORAGE_KEY));
      if (stored) {
        activeCompanyHeaderId = stored;
        return stored;
      }
    } catch {
      // ignore storage read errors
    }
  }
  return null;
}

export function scopedTenantStorageKey(baseKey: string, companyId?: number | null): string {
  const cid = parsePositiveCompanyId(companyId) ?? getActiveCompanyHeaderId();
  return cid ? `${baseKey}:c${cid}` : baseKey;
}

export function setSessionToken(token: string | null): void {
  sessionToken = token || null;
}

export function getSessionToken(): string | null {
  return sessionToken;
}

export function setCsrfToken(token: string | null): void {
  csrfToken = token || null;
}

export function getCsrfToken(): string | null {
  return csrfToken;
}

function csrfHeaderFor(method?: string): Record<string, string> {
  const m = (method || 'GET').toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return {};
  return csrfToken ? { 'X-CSRF-Token': csrfToken } : {};
}

export function getAuthHeaders(method?: string): Record<string, string> {
  const cid = getActiveCompanyHeaderId();
  return {
    ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
    ...(cid ? { 'X-Company-Id': String(cid) } : {}),
    ...csrfHeaderFor(method),
  };
}

/** Fetch and cache a fresh CSRF token for the current session. */
export async function refreshCsrfToken(): Promise<string | null> {
  try {
    const res = await fetch('/api/auth/csrf-token', {
      credentials: 'include',
      headers: getAuthHeaders('GET'),
    });
    if (!res.ok) return null;
    const data: any = await res.json().catch(() => ({}));
    const token = data?.csrfToken ?? null;
    if (token) csrfToken = token;
    return token;
  } catch {
    return null;
  }
}

function buildHeaders(init: RequestInit, jsonContentType: boolean): Headers {
  const headers = new Headers(init.headers || {});
  if (jsonContentType && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (sessionToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${sessionToken}`);
  }
  const cid = getActiveCompanyHeaderId();
  if (cid && !headers.has('X-Company-Id')) {
    headers.set('X-Company-Id', String(cid));
  }
  const csrf = csrfHeaderFor(init.method);
  if (csrf['X-CSRF-Token'] && !headers.has('X-CSRF-Token')) {
    headers.set('X-CSRF-Token', csrf['X-CSRF-Token']);
  }
  return headers;
}

function shouldSuppressSessionExpired(url: string): boolean {
  return (
    url.startsWith('/api/auth/status') ||
    url.startsWith('/api/auth/login') ||
    url.startsWith('/api/auth/register') ||
    url.startsWith('/api/auth/supabase-session')
  );
}

/**
 * Perform a JSON request against the API.
 *
 * - Enforces online-only fail-closed policy before network calls on mutations.
 * - Sends the session cookie (`credentials: 'include'`) and in-memory Bearer token.
 * - Parses the body defensively (empty/non-JSON bodies become `{}`).
 * - Throws an `ApiError` with the server's own message where available.
 * - Emits `SESSION_EXPIRED_EVENT` on HTTP 401 so the app can re-verify the session.
 */
export async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const mutating = isMutatingMethod(init.method);
  if (mutating && isBrowserOffline()) {
    throw offlineErrorFor(url, 'OFFLINE_ONLINE_ONLY');
  }

  let res: Response;
  try {
    res = await fetch(url, {
      credentials: 'include',
      ...init,
      headers: buildHeaders(init, true),
    });
  } catch (err) {
    if (mutating) {
      throw offlineErrorFor(url, 'NETWORK_OFFLINE', err);
    }
    throw new ApiError(
      'Unable to reach the server. Check your connection and retry loading this view.',
      0,
      { code: 'NETWORK_OFFLINE', offline: true },
      'NETWORK_OFFLINE'
    );
  }

  let body: any = {};
  try {
    body = await res.json();
  } catch {
    body = {};
  }

  if (!res.ok) {
    if (res.status === 401 && !shouldSuppressSessionExpired(url)) notifySessionExpired();
    const message =
      body?.error ||
      body?.message ||
      (res.status === 401
        ? 'Your session has expired. Please sign in again.'
        : `Request failed (${res.status})`);
    throw new ApiError(message, res.status, body);
  }

  return body as T;
}

/**
 * Perform a request and return the raw envelope instead of throwing.
 * Used by the auth flows, which need to distinguish 401/403 from transport errors.
 */
export async function requestJsonRaw<T = any>(
  url: string,
  init: RequestInit = {}
): Promise<{ ok: boolean; status: number; data: T }> {
  const mutating = isMutatingMethod(init.method);
  if (mutating && isBrowserOffline()) {
    const scope = getMutationScopeFromUrl(url);
    return {
      ok: false,
      status: 0,
      data: {
        error: formatOfflineMutationMessage(scope.label),
        code: 'OFFLINE_ONLINE_ONLY',
      } as T,
    };
  }

  let res: Response;
  try {
    res = await fetch(url, {
      credentials: 'include',
      ...init,
      headers: buildHeaders(init, true),
    });
  } catch {
    const scope = getMutationScopeFromUrl(url);
    return {
      ok: false,
      status: 0,
      data: mutating
        ? ({ error: formatOfflineMutationMessage(scope.label), code: 'NETWORK_OFFLINE' } as T)
        : ({} as T),
    };
  }

  let data: any = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (res.status === 401 && !shouldSuppressSessionExpired(url)) notifySessionExpired();
  return { ok: res.ok, status: res.status, data };
}

/**
 * Fetch a binary payload (CSV export, attachment download).
 * Throws `ApiError` on failure so callers get the same error semantics.
 */
export async function requestBlob(url: string, init: RequestInit = {}): Promise<Blob> {
  const mutating = isMutatingMethod(init.method);
  if (mutating && isBrowserOffline()) {
    throw offlineErrorFor(url, 'OFFLINE_ONLINE_ONLY');
  }

  let res: Response;
  try {
    res = await fetch(url, {
      credentials: 'include',
      ...init,
      headers: buildHeaders(init, false),
    });
  } catch (err) {
    if (mutating) {
      throw offlineErrorFor(url, 'NETWORK_OFFLINE', err);
    }
    throw new ApiError(
      'Unable to reach the server to download this file. Reconnect and retry.',
      0,
      { code: 'NETWORK_OFFLINE', offline: true },
      'NETWORK_OFFLINE'
    );
  }

  if (!res.ok) {
    if (res.status === 401) notifySessionExpired();
    let message = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      message = body?.error || message;
    } catch {
      // non-JSON error body
    }
    throw new ApiError(message, res.status);
  }
  return res.blob();
}

/** Build a query string from a flat object, skipping empty values. */
export function buildQuery(
  params: Record<string, string | number | boolean | undefined | null>
): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') {
      qs.set(k, String(v));
    }
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}

/** Trigger a browser download for a blob. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(blobUrl);
}
