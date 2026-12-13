import React, { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, RefreshCw, WifiOff } from 'lucide-react';

interface WelcomeBandProps {
  /** Display name used in the greeting; falls back to a neutral greeting. */
  name?: string | null;
  /** Truthful last successful financial load (ISO), or null if never loaded. */
  lastSyncedAt?: string | null;
  /** Whether a refresh is currently in flight. */
  syncing?: boolean;
  /** Trigger a server financial refresh (wired to refreshFinancialData). */
  onSync: () => void;
  /** Optional navigation trigger to open executive analytics/reports. */
  onOpenReports?: () => void;
}

function getGreeting(now: Date): string {
  const hour = now.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

/**
 * Executive frosted welcome band aligned with the PrimeERP dashboard header:
 * time-aware greeting, editorial serif date lockup, pill connection/sync bar
 * backed strictly by `navigator.onLine` and `refreshFinancialData`.
 */
export const WelcomeBand: React.FC<WelcomeBandProps> = ({
  name,
  lastSyncedAt,
  syncing = false,
  onSync,
  onOpenReports,
}) => {
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [now, setNow] = useState(() => new Date());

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

  // Keep the clock fresh without a heavy timer.
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const greetingName = name?.trim().split(/\s+/)[0] || 'Team';
  const greeting = getGreeting(now);
  const fullDateLabel = new Intl.DateTimeFormat('en', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(now);
  const timeLabel = new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit' }).format(now);
  const syncedLabel = lastSyncedAt
    ? new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit' }).format(new Date(lastSyncedAt))
    : null;

  return (
    <section className="welcome-band" aria-label="Welcome and sync status">
      <div className="welcome-band-copy">
        <div className="welcome-band-eyebrow">
          <span>{greeting},</span>
          <span className="welcome-band-name">{greetingName}</span>
          <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
          <span className="tabular-nums text-2xs font-medium text-slate-500 dark:text-slate-400">{timeLabel}</span>
        </div>
        <h1 className="welcome-band-title">{fullDateLabel}</h1>
        <p className="welcome-band-subtitle">
          Live operational exceptions, cash position and printing contract pipeline.
        </p>
      </div>

      <div className="welcome-band-status">
        <span
          className="welcome-pill"
          title={isOnline ? 'Connected to the server' : 'Offline — changes sync when the connection returns'}
        >
          <span className={`welcome-online ${isOnline ? '' : 'is-offline'}`}>
            {isOnline ? (
              <span className="welcome-online-dot" aria-hidden="true" />
            ) : (
              <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {isOnline ? 'Online' : 'Offline'}
          </span>
          {syncedLabel && !syncing && (
            <>
              <span className="welcome-divider" aria-hidden="true" />
              <span className="welcome-synced tabular-nums" title={`Last successful financial load at ${syncedLabel}`}>
                <CheckCircle2 className="h-3 w-3 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                Synced {syncedLabel}
              </span>
            </>
          )}
        </span>

        <button
          type="button"
          className="btn btn-secondary btn-sm welcome-sync"
          onClick={onSync}
          disabled={syncing}
          title={syncedLabel ? `Last synced ${syncedLabel}. Click to refresh.` : 'Refresh server financial data'}
        >
          {syncing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {syncing ? 'Syncing…' : 'Sync Now'}
        </button>

        {onOpenReports && (
          <button
            type="button"
            className="btn btn-primary btn-sm rounded-full px-3.5"
            onClick={onOpenReports}
          >
            Financial Dashboard
          </button>
        )}
      </div>
    </section>
  );
};