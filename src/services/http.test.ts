import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getActiveCompanyHeaderId,
  getAuthHeaders,
  getCsrfToken,
  getSessionToken,
  requestJson,
  requestJsonRaw,
  scopedTenantStorageKey,
  SESSION_EXPIRED_EVENT,
  setActiveCompanyHeaderId,
  setCsrfToken,
  setSessionToken,
} from './http';

describe('http auth transport', () => {
  afterEach(() => {
    setSessionToken(null);
    setCsrfToken(null);
    setActiveCompanyHeaderId(null);
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('attaches in-memory Bearer sessionToken and X-CSRF-Token on mutations', async () => {
    setSessionToken('tok.sig');
    setCsrfToken('csrf-123');

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    await requestJson('/api/accounts', { method: 'POST', body: JSON.stringify({ name: 'Test' }) });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect(init.credentials).toBe('include');
    const headers = init.headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer tok.sig');
    expect(headers.get('X-CSRF-Token')).toBe('csrf-123');
    expect(getSessionToken()).toBe('tok.sig');
    expect(getCsrfToken()).toBe('csrf-123');
    expect(getAuthHeaders('GET')).toEqual({ Authorization: 'Bearer tok.sig' });
  });

  it('persists per-tab X-Company-Id in sessionStorage and attaches it to requests', async () => {
    setActiveCompanyHeaderId(42);
    expect(getActiveCompanyHeaderId()).toBe(42);
    expect(sessionStorage.getItem('pms:tab:companyId')).toBe('42');
    expect(scopedTenantStorageKey('nexus_company_config')).toBe('nexus_company_config:c42');
    expect(scopedTenantStorageKey('nexus_company_config', 9)).toBe('nexus_company_config:c9');
    expect(getAuthHeaders('GET')).toEqual({ 'X-Company-Id': '42' });

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    await requestJson('/api/invoices', { method: 'GET' });
    const [, init] = fetchMock.mock.calls[0];
    const headers = init.headers as Headers;
    expect(headers.get('X-Company-Id')).toBe('42');

    setActiveCompanyHeaderId(null);
    expect(getActiveCompanyHeaderId()).toBeNull();
    expect(sessionStorage.getItem('pms:tab:companyId')).toBeNull();
    expect(scopedTenantStorageKey('nexus_company_config')).toBe('nexus_company_config');
  });

  it('does not emit SESSION_EXPIRED_EVENT on /api/auth/login or /api/auth/status 401 responses', async () => {
    const expiredSpy = vi.fn();
    window.addEventListener(SESSION_EXPIRED_EVENT, expiredSpy);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Invalid credentials' }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Authentication required' }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Session gone' }), { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    await requestJsonRaw('/api/auth/login', { method: 'POST', body: '{}' });
    await requestJsonRaw('/api/auth/status', { method: 'GET' });
    expect(expiredSpy).not.toHaveBeenCalled();

    await requestJsonRaw('/api/accounts', { method: 'GET' });
    expect(expiredSpy).toHaveBeenCalledTimes(1);

    window.removeEventListener(SESSION_EXPIRED_EVENT, expiredSpy);
  });
});
