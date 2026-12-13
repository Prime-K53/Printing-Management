import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  formatOfflineMutationMessage,
  getMutationScopeFromUrl,
  MUTATION_OFFLINE_POLICY,
} from './offlinePolicy';
import { ApiError, requestBlob, requestJson, requestJsonRaw } from '../services/http';

describe('Offline policy enforcement (P2 #8)', () => {
  const originalFetch = globalThis.fetch;
  let onlineSpy: ReturnType<typeof vi.spyOn> | null = null;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    onlineSpy?.mockRestore();
    onlineSpy = null;
  });

  it('registers every mutation domain explicitly as online-only with rationale', () => {
    const domains = Object.values(MUTATION_OFFLINE_POLICY);
    expect(domains.length).toBeGreaterThanOrEqual(10);
    for (const rule of domains) {
      expect(rule.mode).toBe('online-only');
      expect(rule.label.length).toBeGreaterThan(3);
      expect(rule.reason.length).toBeGreaterThan(10);
    }
  });

  it('maps API paths cleanly to mutation scopes and avoids misleading queued promises', () => {
    expect(getMutationScopeFromUrl('/api/pos/checkout').domain).toBe('pos');
    expect(getMutationScopeFromUrl('/api/payroll/run').domain).toBe('payroll');
    expect(getMutationScopeFromUrl('/api/settings/company').domain).toBe('settings');
    expect(getMutationScopeFromUrl('/api/printing/contracts').domain).toBe('printing');

    const msg = formatOfflineMutationMessage('POS checkout');
    expect(msg).toMatch(/online-only/i);
    expect(msg).toMatch(/no background queue/i);
    expect(msg).toMatch(/reconnect and retry/i);
  });

  it('blocks POST/PUT/PATCH/DELETE pre-flight when navigator.onLine is false without invoking fetch', async () => {
    onlineSpy = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as any;

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      await expect(
        requestJson('/api/invoices', { method, body: JSON.stringify({ total: 100 }) })
      ).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(ApiError);
        const apiErr = err as ApiError;
        expect(apiErr.status).toBe(0);
        expect(apiErr.code).toBe('OFFLINE_ONLINE_ONLY');
        expect(apiErr.isOffline).toBe(true);
        expect(apiErr.message).toMatch(/online-only/i);
        expect(apiErr.message).toMatch(/reconnect and retry/i);
        return true;
      });
    }

    await expect(
      requestBlob('/api/payroll/bank-file', { method: 'POST' })
    ).rejects.toMatchObject({ status: 0, code: 'OFFLINE_ONLINE_ONLY' });

    const raw = await requestJsonRaw('/api/pos/checkout', { method: 'POST', body: '{}' });
    expect(raw.ok).toBe(false);
    expect(raw.status).toBe(0);
    expect((raw.data as any).error).toMatch(/online-only/i);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('permits GET reads to hit fetch even if navigator.onLine is false and normalizes network failure', async () => {
    onlineSpy = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    globalThis.fetch = fetchMock as any;

    await expect(requestJson('/api/invoices')).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_OFFLINE',
      isOffline: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
