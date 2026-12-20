import { useEffect, useRef } from 'react';
import { getAuthHeaders } from '../services/http';
import { emitAccountingUpdated } from '../services/accountingApi';
import { invalidateViewCache } from '../services/viewDataCache';

const BROADCAST_CHANNEL_NAME = 'pms-tenant-sync-v1';
const REFRESH_DEBOUNCE_MS = 350;
const BASE_RECONNECT_MS = 1_500;
const MAX_RECONNECT_MS = 20_000;

interface RealtimePayload {
  type?: string;
  companyId?: number;
  scope?: string;
  timestamp?: string;
}

/**
 * Maintains a single, tenant-scoped real-time synchronization subscription:
 * - Connects to the server-authenticated SSE stream `/api/realtime/events`
 *   using `fetch` so Bearer and `X-Company-Id` headers are always verified.
 * - Joins a same-device `BroadcastChannel` strictly filtered by `companyId`.
 * - Debounces cache invalidation and dispatches `ACCOUNTING_UPDATED_EVENT` so
 *   dashboards, tables, and summary cards refresh automatically across sessions.
 * - Reconnects cleanly after network interruptions and aborts on unmount,
 *   logout, or company switch to prevent leaks and stale tenant updates.
 */
export function useRealtimeSync(companyId: number | null | undefined, enabled: boolean): void {
  const debounceTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled || !companyId || companyId <= 0 || typeof window === 'undefined') {
      return;
    }

    let disposed = false;
    let activeController: AbortController | null = null;
    let reconnectTimer: number | null = null;
    let reconnectAttempt = 0;

    let bc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        bc = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      } catch {
        bc = null;
      }
    }

    const scheduleRefresh = (payload?: RealtimePayload, broadcastLocal = false) => {
      if (disposed) return;
      if (payload?.companyId && Number(payload.companyId) !== Number(companyId)) {
        // Strict client-side defense-in-depth: ignore anything for another tenant.
        return;
      }
      if (broadcastLocal && bc) {
        try {
          bc.postMessage({
            type: 'data_changed',
            companyId,
            scope: payload?.scope || 'workspace',
            timestamp: payload?.timestamp || new Date().toISOString(),
          });
        } catch {
          // ignore closed channel
        }
      }
      if (debounceTimerRef.current !== null) return;
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        if (disposed) return;
        invalidateViewCache(undefined, companyId);
        emitAccountingUpdated();
      }, REFRESH_DEBOUNCE_MS);
    };

    if (bc) {
      bc.onmessage = (event: MessageEvent<RealtimePayload>) => {
        if (event.data?.type === 'data_changed' && Number(event.data?.companyId) === Number(companyId)) {
          scheduleRefresh(event.data, false);
        }
      };
    }

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer !== null) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const delay = Math.min(BASE_RECONNECT_MS * 2 ** reconnectAttempt, MAX_RECONNECT_MS);
      reconnectAttempt = Math.min(reconnectAttempt + 1, 6);
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        void connectStream();
      }, delay);
    };

    const connectStream = async () => {
      if (disposed) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;

      try {
        const res = await fetch('/api/realtime/events', {
          method: 'GET',
          credentials: 'include',
          headers: {
            ...getAuthHeaders('GET'),
            Accept: 'text/event-stream',
          },
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          if (res.status === 401 || res.status === 403) {
            return; // Auth middleware / session expiry handler takes over
          }
          scheduleReconnect();
          return;
        }

        reconnectAttempt = 0;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!disposed && !controller.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let splitIdx: number;
          while ((splitIdx = buffer.indexOf('\n\n')) !== -1) {
            const rawBlock = buffer.slice(0, splitIdx);
            buffer = buffer.slice(splitIdx + 2);
            const dataLine = rawBlock
              .split('\n')
              .find(line => line.startsWith('data:'));
            if (!dataLine) continue;
            try {
              const parsed = JSON.parse(dataLine.slice(5).trim()) as RealtimePayload;
              if (parsed?.type === 'data_changed') {
                scheduleRefresh(parsed, true);
              }
            } catch {
              // ignore malformed keep-alive chunk
            }
          }
        }

        if (!disposed && !controller.signal.aborted) {
          scheduleReconnect();
        }
      } catch {
        if (!disposed && !controller.signal.aborted) {
          scheduleReconnect();
        }
      }
    };

    const handleOnline = () => {
      if (disposed) return;
      reconnectAttempt = 0;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      // Revalidate authoritative server data immediately after reconnection.
      scheduleRefresh({ type: 'data_changed', companyId, scope: 'reconnect' }, false);
      void connectStream();
    };

    window.addEventListener('online', handleOnline);
    void connectStream();

    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      activeController?.abort();
      if (bc) {
        bc.close();
      }
    };
  }, [companyId, enabled]);
}
