import { getActiveCompanyHeaderId, SESSION_EXPIRED_EVENT } from './http';
import { isTestEnvironment } from '../components/animation/motionTokens';

const DEFAULT_MAX_AGE_MS = 10 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 120;

interface CacheEntry<T = unknown> {
  value: T;
  updatedAt: number;
}

export interface ViewDataCacheOptions {
  maxAgeMs?: number;
  maxEntries?: number;
  allowInTest?: boolean;
}

function resolveTenantScope(companyId?: number | null): string {
  const id = companyId ?? getActiveCompanyHeaderId();
  return id && Number.isFinite(id) && id > 0 ? String(id) : 'anon';
}

export class ViewDataCacheStore {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly maxAgeMs: number;
  private readonly maxEntries: number;
  private readonly allowInTest: boolean;

  constructor(options: ViewDataCacheOptions = {}) {
    this.maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.allowInTest = options.allowInTest ?? false;
  }

  private isDisabled(): boolean {
    return !this.allowInTest && isTestEnvironment();
  }

  private buildKey(key: string, companyId?: number | null): string {
    return `${resolveTenantScope(companyId)}:${key}`;
  }

  get<T>(key: string, companyId?: number | null): T | undefined {
    if (this.isDisabled()) return undefined;
    const scoped = this.buildKey(key, companyId);
    const entry = this.entries.get(scoped);
    if (!entry) return undefined;
    if (Date.now() - entry.updatedAt > this.maxAgeMs) {
      this.entries.delete(scoped);
      return undefined;
    }
    // Refresh insertion order for LRU eviction.
    this.entries.delete(scoped);
    this.entries.set(scoped, entry);
    return entry.value as T;
  }

  set<T>(key: string, value: T, companyId?: number | null): void {
    if (this.isDisabled()) return;
    const scoped = this.buildKey(key, companyId);
    if (this.entries.has(scoped)) {
      this.entries.delete(scoped);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(scoped, { value, updatedAt: Date.now() });
  }

  invalidate(prefix?: string, companyId?: number | null): void {
    const scopePrefix = `${resolveTenantScope(companyId)}:`;
    const matchPrefix = prefix ? `${scopePrefix}${prefix}` : scopePrefix;
    for (const k of Array.from(this.entries.keys())) {
      if (k.startsWith(matchPrefix)) {
        this.entries.delete(k);
      }
    }
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

export function createViewDataCache(options?: ViewDataCacheOptions): ViewDataCacheStore {
  return new ViewDataCacheStore(options);
}

const sharedCache = new ViewDataCacheStore();

if (typeof window !== 'undefined') {
  window.addEventListener(SESSION_EXPIRED_EVENT, () => {
    sharedCache.clear();
  });
}

export function getViewCache<T>(key: string, companyId?: number | null): T | undefined {
  return sharedCache.get<T>(key, companyId);
}

export function setViewCache<T>(key: string, value: T, companyId?: number | null): void {
  sharedCache.set<T>(key, value, companyId);
}

export function invalidateViewCache(prefix?: string, companyId?: number | null): void {
  sharedCache.invalidate(prefix, companyId);
}

export function clearViewCache(): void {
  sharedCache.clear();
}
