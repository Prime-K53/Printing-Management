import React, { useCallback, useEffect, useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import {
  ACCOUNTING_UPDATED_EVENT,
  accountingApi,
} from '../../services/accountingApi';
import type { ApiTrialBalanceReport } from '../../services/accountingApi';
import { formatCurrency } from '../../utils/currency';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Rows3,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';

type VerifyState = 'loading' | 'ready' | 'error' | 'restricted';

export const StatusBar: React.FC = () => {
  const {
    companyProfile,
    tableDensity,
    setTableDensity,
    triggerShortcutNotice,
    financialData,
    refreshFinancialData,
    activeFinancialYear,
    activeFinancialYearId,
  } = useAccounting();
  const { activeCompany, hasPermission } = useAuth();
  const currency = companyProfile.currency || 'K';
  const canVerify = hasPermission('reports:read');

  const [state, setState] = useState<VerifyState>(canVerify ? 'loading' : 'restricted');
  const [trialBalance, setTrialBalance] = useState<ApiTrialBalanceReport | null>(null);
  // Financial-year context lives in the topbar company control (single source);
  // the status bar only carries verification, freshness and connection state.

  // Connection state for the status bar (same pattern as the POS banner).
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const loadVerification = useCallback(async () => {
    if (!canVerify) {
      setState('restricted');
      setTrialBalance(null);
      return;
    }
    setState(prev => (prev === 'ready' ? prev : 'loading'));
    const today = new Date().toISOString().slice(0, 10);
    const startDate =
      activeFinancialYearId === 'all'
        ? '2000-01-01'
        : activeFinancialYear?.startDate ?? `${new Date().getFullYear()}-01-01`;
    const endDate =
      activeFinancialYearId === 'all'
        ? today
        : activeFinancialYear?.endDate ?? today;
    try {
      const report = await accountingApi.getTrialBalance({ startDate, endDate });
      setTrialBalance(report);
      setState('ready');
    } catch {
      setState('error');
      setTrialBalance(null);
    }
  }, [canVerify, activeFinancialYear?.startDate, activeFinancialYear?.endDate, activeFinancialYearId]);

  useEffect(() => {
    loadVerification();
  }, [loadVerification, activeCompany?.id]);

  useEffect(() => {
    const handler = () => {
      loadVerification();
    };
    window.addEventListener(ACCOUNTING_UPDATED_EVENT, handler);
    return () => window.removeEventListener(ACCOUNTING_UPDATED_EVENT, handler);
  }, [loadVerification]);

  const ar = (trialBalance?.rows || [])
    .filter(r => r.accountType === 'AccountsReceivable')
    .reduce((sum, r) => sum + r.netBalanceNum, 0);
  const ap = (trialBalance?.rows || [])
    .filter(r => r.accountType === 'AccountsPayable')
    .reduce((sum, r) => sum + Math.abs(r.netBalanceNum), 0);
  const cash = (trialBalance?.rows || [])
    .filter(r => r.accountType === 'Bank')
    .reduce((sum, r) => sum + r.netBalanceNum, 0);

  /**
   * Truthful freshness of the backend-owned financial collections.
   *
   * A failed load must never look like current data: `unavailable` means the
   * request failed and nothing was ever loaded, `stale` means the visible rows
   * are real but predate a failed refresh, and `current` means the last load
   * succeeded.
   */
  const financialStates = Object.values(financialData);
  const hasUnavailable = financialStates.some(d => d.status === 'error');
  const hasStale = financialStates.some(d => d.stale);
  const isInitialLoading = financialStates.some(d => d.status === 'loading');
  const lastLoadedAt = financialStates.reduce<string | null>((acc, d) => {
    if (!d.loadedAt) return acc;
    return !acc || d.loadedAt > acc ? d.loadedAt : acc;
  }, null);
  const financialFreshness: 'loading' | 'unavailable' | 'stale' | 'current' = hasUnavailable
    ? 'unavailable'
    : hasStale
      ? 'stale'
      : isInitialLoading
        ? 'loading'
        : 'current';
  const retryFinancialData = () => {
    refreshFinancialData();
    triggerShortcutNotice('Retrying the server financial load…', 'info');
  };

  return (
    <footer className="statusbar no-print" data-freshness={financialFreshness}>
      <div className="flex min-w-0 items-center gap-4">
        {/* Ledger verification from the server GL, not from a browser cache */}
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          {state === 'loading' && (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400 shrink-0" />
              <span>Verifying ledger against server GL…</span>
            </>
          )}
          {state === 'ready' && trialBalance && trialBalance.isBalanced && (
            <>
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                Ledger balanced (ΣD = ΣC)
              </span>
            </>
          )}
          {state === 'ready' && trialBalance && !trialBalance.isBalanced && (
            <>
              <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              <span className="text-amber-600 dark:text-amber-400 font-semibold">
                Trial balance differs by {formatCurrency(Number(trialBalance.difference || 0), currency)}
              </span>
            </>
          )}
          {state === 'restricted' && (
            <>
              <ShieldCheck className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>Ledger verification requires reports access</span>
            </>
          )}
          {state === 'error' && (
            <>
              <WifiOff className="w-3.5 h-3.5 text-rose-500 shrink-0" />
              <button
                type="button"
                onClick={loadVerification}
                className="text-rose-600 dark:text-rose-400 font-semibold hover:underline"
                title="Retry ledger verification"
              >
                Ledger verification unavailable — retry
              </button>
            </>
          )}
        </div>

        {state === 'ready' && (
          <>
            {/* GL control balances from the trial balance — labelled as such
                because aging reports (dashboard A/R panel) can differ. */}
            <div
              className="hidden md:flex items-center gap-1 tabular-nums whitespace-nowrap"
              title="GL bank control balance (trial balance)"
            >
              <span className="text-slate-400">GL Cash:</span>
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                {formatCurrency(cash, currency)}
              </span>
            </div>

            <div
              className="hidden lg:flex items-center gap-1 tabular-nums whitespace-nowrap"
              title="GL receivables control balance (trial balance); aging detail may differ"
            >
              <span className="text-slate-400">GL A/R:</span>
              <span className="font-semibold text-brand-700 dark:text-brand-300">
                {formatCurrency(ar, currency)}
              </span>
            </div>

            <div
              className="hidden lg:flex items-center gap-1 tabular-nums whitespace-nowrap"
              title="GL payables control balance (trial balance); aging detail may differ"
            >
              <span className="text-slate-400">GL A/P:</span>
              <span className="font-semibold text-rose-600 dark:text-rose-400">
                {formatCurrency(ap, currency)}
              </span>
            </div>
          </>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-3">
        <button
          onClick={() => {
            const next = tableDensity === 'compact' ? 'comfortable' : 'compact';
            setTableDensity(next);
            triggerShortcutNotice(`Ledger density set to ${next}`);
          }}
          className="hidden sm:flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-200 transition-colors cursor-pointer"
          title="Toggle ledger row density"
        >
          <Rows3 className="w-3 h-3" />
          <span className="capitalize">{tableDensity} rows</span>
        </button>

        <span aria-hidden="true" className="hidden h-3.5 w-px bg-slate-200 sm:inline dark:bg-white/10">|</span>

        <div
          aria-live="polite"
          className="flex items-center gap-1.5 whitespace-nowrap"
          title={
            lastLoadedAt
              ? `Last successful financial load at ${new Date(lastLoadedAt).toLocaleTimeString()}`
              : 'No successful financial load yet'
          }
        >
          {financialFreshness === 'loading' && (
            <>
              <Loader2 className="w-3 h-3 animate-spin text-slate-400 shrink-0" />
              <span className="hidden sm:inline">Loading financial data…</span>
              <span className="sm:hidden">Loading…</span>
            </>
          )}
          {financialFreshness === 'unavailable' && (
            <>
              <WifiOff className="w-3 h-3 text-rose-500 shrink-0" />
              <button
                type="button"
                onClick={retryFinancialData}
                className="text-rose-600 dark:text-rose-400 font-semibold hover:underline"
                title="Retry loading financial data from the server"
              >
                <span className="hidden sm:inline">Financial data unavailable — retry</span>
                <span className="sm:hidden">Retry</span>
              </button>
            </>
          )}
          {financialFreshness === 'stale' && (
            <>
              <AlertTriangle className="w-3 h-3 text-amber-500 shrink-0" />
              <span className="hidden sm:inline text-amber-600 dark:text-amber-400 font-semibold">
                Some financial data stale — refresh failed
              </span>
              <button
                type="button"
                onClick={retryFinancialData}
                className="text-amber-700 dark:text-amber-300 font-semibold hover:underline"
                title="Retry loading financial data from the server"
              >
                Retry
              </button>
            </>
          )}
          {financialFreshness === 'current' && (
            <>
              <ShieldCheck className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="hidden sm:inline">Financial data current</span>
              {lastLoadedAt && (
                <span
                  className="hidden md:inline tabular-nums"
                  title={`Last successful financial load at ${new Date(lastLoadedAt).toLocaleTimeString()}`}
                >
                  · Synced {new Date(lastLoadedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
            </>
          )}
        </div>

        <span
          aria-hidden="true"
          className="hidden h-3.5 w-px bg-slate-200 md:inline dark:bg-white/10"
        />

        <div
          className="hidden items-center gap-1.5 whitespace-nowrap md:flex"
          title={
            isOnline
              ? 'Connected to the server'
              : 'Offline — financial and operational actions are online-only (no background queue). Reconnect and retry.'
          }
        >
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              isOnline ? 'bg-emerald-500' : 'bg-rose-500'
            }`}
            aria-hidden="true"
          />
          <span
            className={
              isOnline
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'font-semibold text-rose-600 dark:text-rose-400'
            }
          >
            {isOnline ? 'Online' : 'Offline · Online-only'}
          </span>
        </div>

      </div>
    </footer>
  );
};
