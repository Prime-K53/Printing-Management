import React, { createContext, useCallback, useContext, useEffect, useState, ReactNode } from 'react';
import {
  getActiveCompanyHeaderId,
  refreshCsrfToken,
  requestJsonRaw,
  scopedTenantStorageKey,
  SESSION_EXPIRED_EVENT,
  setActiveCompanyHeaderId,
  setCsrfToken,
  setSessionToken,
} from '../services/http';
import { settingsApi } from '../services/settingsApi';
import { clearViewCache } from '../services/viewDataCache';
import { clearDeliveryOutbox } from '../services/deliveryOfflineSync';
import {
  clearOfflineData,
  clearOfflineSessionSnapshot,
  loadOfflineSessionSnapshot,
  saveOfflineSessionSnapshot,
} from '../services/offlineDb';
import {
  getPendingLogoutSummary,
  getPendingLogoutSummaryAcrossCompanies,
  PendingLogoutSummary,
  runFullSyncCycle,
} from '../services/offlineSyncEngine';
import { LogoutConfirmModal } from '../components/modals/LogoutConfirmModal';

export type ServerCompanyRole =
  | 'Administrator'
  | 'Bookkeeper'
  | 'Accountant'
  | 'ProductionManager'
  | 'Read-Only';

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  displayName: string;
  mustChangePassword: boolean;
}

export interface AuthorizedCompany {
  id: number;
  slug: string;
  name: string;
  legalName?: string;
  currencySymbol?: string;
  baseCurrency?: string;
  role: ServerCompanyRole;
  isDefault?: boolean;
}

export interface ActiveCompanyContext {
  id: number;
  slug: string;
  name: string;
  role: ServerCompanyRole;
}

interface AuthContextValue {
  loading: boolean;
  authenticated: boolean;
  user: AuthUser | null;
  activeCompany: ActiveCompanyContext | null;
  permissions: string[];
  companies: AuthorizedCompany[];
  authError: string | null;
  twoFactorRequired: boolean;
  isOfflineSession: boolean;
  clearAuthError: () => void;
  hasPermission: (perm: string) => boolean;
  refreshStatus: () => Promise<void>;
  login: (
    identifier: string,
    password: string,
    companyId?: number,
    twoFactorCode?: string
  ) => Promise<boolean>;
  register: (payload: {
    username: string;
    email: string;
    displayName: string;
    password: string;
    companyName: string;
  }) => Promise<boolean>;
  acceptInvitation: (token: string, password: string) => Promise<{ ok: boolean; message?: string }>;
  requestPasswordRecovery: (
    email: string
  ) => Promise<{ ok: boolean; message: string; devRecoveryToken?: string }>;
  resetPassword: (token: string, newPassword: string) => Promise<{ ok: boolean; message: string }>;
  switchCompany: (companyId: number) => Promise<boolean>;
  createCompany: (payload: {
    name: string;
    legalName?: string;
    ein?: string;
    currencySymbol?: string;
    baseCurrency?: string;
  }) => Promise<boolean>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

async function apiJson<T>(url: string, options: RequestInit = {}): Promise<{ ok: boolean; status: number; data: T }> {
  return requestJsonRaw<T>(url, options);
}

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [loading, setLoading] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeCompany, setActiveCompany] = useState<ActiveCompanyContext | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [companies, setCompanies] = useState<AuthorizedCompany[]>([]);
  const [authError, setAuthError] = useState<string | null>(null);
  const [twoFactorRequired, setTwoFactorRequired] = useState(false);
  const [isOfflineSession, setIsOfflineSession] = useState(false);
  const [logoutGuardOpen, setLogoutGuardOpen] = useState(false);
  const [logoutGuardSyncing, setLogoutGuardSyncing] = useState(false);
  const [logoutGuardError, setLogoutGuardError] = useState<string | null>(null);
  const [logoutPendingSummary, setLogoutPendingSummary] = useState<PendingLogoutSummary>({
    pendingRecords: 0,
    failedRecords: 0,
    deadLetterRecords: 0,
    pendingAttachments: 0,
    pendingDeliveries: 0,
    conflicts: 0,
    totalPending: 0,
  });

  // Company-scoped document config (logo, identity, template settings) is
  // cached in localStorage for the PDF generators. It must never survive a
  // company switch or sign-out, or documents would carry the previous
  // company's branding.
  const clearCompanyConfigCache = useCallback((companyId?: number | null, purgeAllTenants = false) => {
    clearViewCache();
    try {
      const targetId = companyId ?? getActiveCompanyHeaderId();
      if (targetId) {
        localStorage.removeItem(scopedTenantStorageKey('nexus_company_config', targetId));
        localStorage.removeItem(scopedTenantStorageKey('company_config', targetId));
        localStorage.removeItem(scopedTenantStorageKey('prime_master_settings', targetId));
      }
      localStorage.removeItem('nexus_company_config');
      localStorage.removeItem('company_config');
      localStorage.removeItem('prime_master_settings');

      if (purgeAllTenants) {
        const tenantPrefixes = [
          'nexus_company_config',
          'company_config',
          'prime_master_settings',
          'pms_workspace_prefs_v1',
          'prime:fy:',
          'prime_fy_',
          'pms:fy:',
        ];
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const key = localStorage.key(i);
          if (key && tenantPrefixes.some(prefix => key === prefix || key.startsWith(prefix))) {
            localStorage.removeItem(key);
          }
        }
        try {
          sessionStorage.removeItem('pms:pos:suspendId');
        } catch {
          // ignore sessionStorage privacy errors
        }
        if (typeof navigator !== 'undefined' && navigator.serviceWorker?.controller) {
          navigator.serviceWorker.controller.postMessage('CLEAR_RUNTIME_CACHE');
        }
      }
    } catch {
      // Storage unavailable (privacy mode / SSR) — nothing cached to clear.
    }
  }, []);

  const resyncCompanyConfigCache = useCallback((companyId?: number | null) => {
    clearCompanyConfigCache(companyId);
    void settingsApi.getAll().catch(() => undefined);
  }, [clearCompanyConfigCache]);

  const applySessionPayload = useCallback((data: any) => {
    if (data?.authenticated) {
      const prevCompanyId = getActiveCompanyHeaderId();
      // Populate in-memory auth & CSRF tokens and tab-scoped company ID
      // synchronously before React renders <AccountingProvider>.
      if (data?.sessionToken) {
        setSessionToken(String(data.sessionToken));
      }
      const nextCompanyId = Number(data?.activeCompany?.id || 0);
      if (prevCompanyId && nextCompanyId && prevCompanyId !== nextCompanyId) {
        clearViewCache();
      }
      setActiveCompanyHeaderId(nextCompanyId > 0 ? nextCompanyId : null);
      setCsrfToken(data?.csrfToken ?? null);
      setAuthenticated(true);
      setUser(data.user || null);
      setActiveCompany(data.activeCompany || null);
      setPermissions(Array.isArray(data.permissions) ? data.permissions : []);
      setCompanies(Array.isArray(data.companies) ? data.companies : []);
      setAuthError(null);
      setIsOfflineSession(Boolean(data?.__offlineRestored));
      if (!data?.__offlineRestored && data?.user && data?.activeCompany) {
        void saveOfflineSessionSnapshot({
          user: data.user,
          activeCompany: data.activeCompany,
          companies: Array.isArray(data.companies) ? data.companies : [],
          permissions: Array.isArray(data.permissions) ? data.permissions : [],
        }).catch(() => undefined);
      }
      if (!data?.__offlineRestored && !data?.csrfToken) void refreshCsrfToken();
    } else {
      const prevCompanyId = getActiveCompanyHeaderId();
      setActiveCompanyHeaderId(null);
      setSessionToken(null);
      setCsrfToken(null);
      setAuthenticated(false);
      setIsOfflineSession(false);
      setUser(null);
      setActiveCompany(null);
      setPermissions([]);
      setCompanies([]);
      clearCompanyConfigCache(prevCompanyId, true);
      void clearOfflineSessionSnapshot().catch(() => undefined);
    }
  }, [clearCompanyConfigCache]);

  const refreshStatus = useCallback(async () => {
    try {
      let { ok, status, data } = await apiJson<any>('/api/auth/status', { method: 'GET' });
      // If this tab held an X-Company-Id that was revoked or belongs to another
      // user's session, drop the stale tab header and re-query the session default.
      if (!ok && status === 403 && getActiveCompanyHeaderId()) {
        setActiveCompanyHeaderId(null);
        ({ ok, status, data } = await apiJson<any>('/api/auth/status', { method: 'GET' }));
      }
      if (ok && data?.authenticated) {
        applySessionPayload(data);
      } else if (status === 0) {
        // Network unreachable — safely restore last token-free session snapshot for offline viewing/queueing.
        const snap = await loadOfflineSessionSnapshot().catch(() => null);
        if (snap) {
          applySessionPayload({
            authenticated: true,
            __offlineRestored: true,
            user: snap.user,
            activeCompany: snap.activeCompany,
            companies: snap.companies,
            permissions: snap.permissions,
          });
        } else {
          applySessionPayload({ authenticated: false });
        }
      } else {
        // Explicit server 401 / unauthenticated — never restore an expired or revoked session.
        applySessionPayload({ authenticated: false });
      }
    } catch {
      const snap = await loadOfflineSessionSnapshot().catch(() => null);
      if (snap) {
        applySessionPayload({
          authenticated: true,
          __offlineRestored: true,
          user: snap.user,
          activeCompany: snap.activeCompany,
          companies: snap.companies,
          permissions: snap.permissions,
        });
      } else {
        applySessionPayload({ authenticated: false });
      }
    } finally {
      setLoading(false);
    }
  }, [applySessionPayload]);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  // When connectivity returns while in an offline-restored session, re-verify with the server.
  useEffect(() => {
    if (!isOfflineSession) return undefined;
    const onOnline = () => {
      void refreshStatus();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [isOfflineSession, refreshStatus]);

  // Any API client that receives a 401 emits SESSION_EXPIRED_EVENT.
  // Re-verify the session so the app drops to the sign-in screen with a
  // clear message instead of showing a generic "Request failed".
  useEffect(() => {
    const onSessionExpired = () => {
      refreshStatus();
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
  }, [refreshStatus]);

  const login = async (
    identifier: string,
    password: string,
    companyId?: number,
    twoFactorCode?: string
  ) => {
    setAuthError(null);
    setTwoFactorRequired(false);
    setActiveCompanyHeaderId(null);
    const { ok, data } = await apiJson<any>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        identifier,
        password,
        ...(companyId ? { companyId } : {}),
        ...(twoFactorCode ? { twoFactorCode } : {}),
      }),
    });
    if (!ok) {
      if (data?.twoFactorRequired) {
        setTwoFactorRequired(true);
        setAuthError(data?.error || 'Two-factor authentication code required');
      } else {
        setAuthError(data?.error || 'Sign-in failed');
      }
      return false;
    }
    applySessionPayload(data);
    return true;
  };

  const register = async (payload: {
    username: string;
    email: string;
    displayName: string;
    password: string;
    companyName: string;
  }) => {
    setAuthError(null);
    setActiveCompanyHeaderId(null);
    const { ok, data } = await apiJson<any>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!ok) {
      setAuthError(data?.error || 'Registration failed');
      return false;
    }
    applySessionPayload(data);
    return true;
  };

  const acceptInvitation = async (token: string, password: string) => {
    setAuthError(null);
    const { ok, data } = await apiJson<any>('/api/invitations/accept', {
      method: 'POST',
      body: JSON.stringify({ token, password }),
    });
    if (!ok) {
      setAuthError(data?.error || 'Invitation acceptance failed');
      return { ok: false, message: data?.error || 'Invitation acceptance failed' };
    }
    return { ok: true, message: data?.message || 'Invitation accepted. You may now sign in.' };
  };

  const requestPasswordRecovery = async (email: string) => {
    setAuthError(null);
    const { ok, data } = await apiJson<any>('/api/auth/password-recovery', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    if (!ok) {
      setAuthError(data?.error || 'Unable to process recovery request');
      return { ok: false, message: data?.error || 'Unable to process recovery request' };
    }
    return {
      ok: true,
      message: data?.message || 'Recovery instructions issued.',
      devRecoveryToken: data?.devRecoveryToken,
    };
  };

  const resetPassword = async (token: string, newPassword: string) => {
    setAuthError(null);
    const { ok, data } = await apiJson<any>('/api/auth/password-reset', {
      method: 'POST',
      body: JSON.stringify({ token, newPassword }),
    });
    if (!ok) {
      setAuthError(data?.error || 'Password reset failed');
      return { ok: false, message: data?.error || 'Password reset failed' };
    }
    return { ok: true, message: data?.message || 'Password updated.' };
  };

  const switchCompany = async (companyId: number) => {
    setAuthError(null);
    const { ok, status, data } = await apiJson<any>('/api/auth/switch-company', {
      method: 'POST',
      body: JSON.stringify({ companyId, tabOnly: true }),
    });
    if (!ok) {
      if (status === 401 || status === 403) {
        await refreshStatus();
      }
      setAuthError(data?.error || 'Company switch failed');
      return false;
    }
    const targetId = Number(data?.activeCompany?.id || companyId);
    setActiveCompanyHeaderId(targetId);
    setActiveCompany(data.activeCompany);
    setPermissions(data.permissions || []);
    setCompanies(data.companies || []);
    setIsOfflineSession(false);
    if (user && data?.activeCompany) {
      void saveOfflineSessionSnapshot({
        user,
        activeCompany: data.activeCompany,
        companies: data.companies || [],
        permissions: data.permissions || [],
      }).catch(() => undefined);
    }
    resyncCompanyConfigCache(targetId);
    return true;
  };

  const createCompany = async (payload: {
    name: string;
    legalName?: string;
    ein?: string;
    currencySymbol?: string;
    baseCurrency?: string;
  }) => {
    setAuthError(null);
    const { ok, data } = await apiJson<any>('/api/companies', {
      method: 'POST',
      body: JSON.stringify({ ...payload, switchImmediately: true, tabOnly: true }),
    });
    if (!ok) {
      setAuthError(data?.error || 'Failed to create company');
      return false;
    }
    const createdId = Number(data?.company?.id || 0);
    if (createdId > 0) {
      setActiveCompanyHeaderId(createdId);
    }
    await refreshStatus();
    resyncCompanyConfigCache(createdId || null);
    return true;
  };

  const executeLogout = async (discardOwnerOutbox: boolean) => {
    const userId = user?.id ?? null;
    try {
      await apiJson('/api/auth/logout', { method: 'POST' });
    } finally {
      await Promise.allSettled([
        discardOwnerOutbox
          ? clearDeliveryOutbox(userId != null ? { userId } : activeCompany?.id ? { companyId: activeCompany.id } : undefined)
          : Promise.resolve(),
        clearOfflineData({
          userId: userId ?? undefined,
          includeOutbox: discardOwnerOutbox,
        }),
        clearOfflineSessionSnapshot(),
      ]);
      setLogoutGuardOpen(false);
      setLogoutGuardError(null);
      setLogoutGuardSyncing(false);
      applySessionPayload({ authenticated: false });
    }
  };

  const logout = async () => {
    const userId = user?.id ?? null;
    const companyIds = [activeCompany?.id, ...companies.map(c => c.id)];
    const summary = await getPendingLogoutSummaryAcrossCompanies(companyIds, userId).catch(() => null);
    if (summary && summary.totalPending > 0) {
      setLogoutPendingSummary(summary);
      setLogoutGuardError(null);
      setLogoutGuardOpen(true);
      return;
    }
    await executeLogout(false);
  };

  const handleSyncAndLogout = async () => {
    const companyId = activeCompany?.id ?? null;
    const userId = user?.id ?? null;
    if (!companyId) {
      await executeLogout(false);
      return;
    }
    setLogoutGuardSyncing(true);
    setLogoutGuardError(null);
    try {
      const status = await runFullSyncCycle(companyId, userId);
      const companyIds = [companyId, ...companies.map(c => c.id)];
      const after = await getPendingLogoutSummaryAcrossCompanies(companyIds, userId);
      setLogoutPendingSummary(after);
      if (after.totalPending === 0) {
        await executeLogout(false);
      } else {
        const activeAfter = await getPendingLogoutSummary(companyId, userId);
        const otherTenantNote =
          after.totalPending > activeAfter.totalPending
            ? ` (${after.totalPending - activeAfter.totalPending} in another company — switch companies to sync them.)`
            : '';
        setLogoutGuardError(
          status.reachable
            ? `${after.totalPending} item${after.totalPending === 1 ? '' : 's'} still could not sync (${after.conflicts} conflict${after.conflicts === 1 ? '' : 's'}).${otherTenantNote} Resolve them before signing out or confirm discard below.`
            : 'Still offline. Reconnect to synchronize your changes, stay signed in, or explicitly confirm discard below.'
        );
      }
    } catch {
      setLogoutGuardError('Synchronization failed. Your local changes are preserved on this device.');
    } finally {
      setLogoutGuardSyncing(false);
    }
  };

  const handleDiscardAndLogout = async () => {
    setLogoutGuardSyncing(true);
    try {
      await executeLogout(true);
    } finally {
      setLogoutGuardSyncing(false);
    }
  };

  const hasPermission = useCallback(
    (perm: string) => permissions.includes(perm),
    [permissions]
  );

  return (
    <AuthContext.Provider
      value={{
        loading,
        authenticated,
        user,
        activeCompany,
        permissions,
        companies,
        authError,
        twoFactorRequired,
        isOfflineSession,
        clearAuthError: () => {
          setAuthError(null);
          setTwoFactorRequired(false);
        },
        hasPermission,
        refreshStatus,
        login,
        register,
        acceptInvitation,
        requestPasswordRecovery,
        resetPassword,
        switchCompany,
        createCompany,
        logout,
      }}
    >
      {children}
      <LogoutConfirmModal
        open={logoutGuardOpen}
        summary={logoutPendingSummary}
        syncing={logoutGuardSyncing}
        errorMessage={logoutGuardError}
        onCancel={() => {
          if (!logoutGuardSyncing) {
            setLogoutGuardOpen(false);
            setLogoutGuardError(null);
          }
        }}
        onSyncAndLogout={handleSyncAndLogout}
        onDiscardAndLogout={handleDiscardAndLogout}
      />
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextValue => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
};
