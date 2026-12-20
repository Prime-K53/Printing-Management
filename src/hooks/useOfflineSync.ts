import { useCallback, useEffect, useState } from 'react';
import {
  computeSyncStatus,
  getSyncStatusSnapshot,
  runFullSyncCycle,
  subscribeSyncStatus,
  SyncStatusSnapshot,
} from '../services/offlineSyncEngine';

/**
 * React hook driving the offline-first background sync engine:
 * - Hydrates IndexedDB incrementally when authenticated and online
 * - Verifies actual backend reachability on `online`, `focus`, and `visibilitychange`
 * - Automatically flushes queued mutations when connectivity returns
 * - Gentle battery-friendly periodic check only when pending changes exist
 */
export function useOfflineSync(
  companyId: number | null | undefined,
  userId: number | null | undefined,
  enabled: boolean
): SyncStatusSnapshot & { syncNow: () => Promise<SyncStatusSnapshot> } {
  const [snapshot, setSnapshot] = useState<SyncStatusSnapshot>(() => getSyncStatusSnapshot());

  useEffect(() => {
    return subscribeSyncStatus(setSnapshot);
  }, []);

  const syncNow = useCallback(async () => {
    if (!enabled || !companyId) return getSyncStatusSnapshot();
    return runFullSyncCycle(companyId, userId ?? null);
  }, [enabled, companyId, userId]);

  useEffect(() => {
    if (!enabled || !companyId) return undefined;

    const boot = async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        await computeSyncStatus(companyId, { reachable: false });
      } else {
        await runFullSyncCycle(companyId, userId ?? null);
      }
    };
    void boot();

    const onOnline = () => {
      void runFullSyncCycle(companyId, userId ?? null);
    };
    const onOffline = () => {
      void computeSyncStatus(companyId, { reachable: false });
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void runFullSyncCycle(companyId, userId ?? null);
      }
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);

    // Lightweight check every 45s while visible only to retry queued items or recover from captive portals
    const interval = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const cur = getSyncStatusSnapshot();
      if (cur.pendingCount > 0 || cur.failedCount > 0 || !cur.reachable) {
        void runFullSyncCycle(companyId, userId ?? null);
      }
    }, 45_000);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(interval);
    };
  }, [enabled, companyId, userId]);

  return { ...snapshot, syncNow };
}
