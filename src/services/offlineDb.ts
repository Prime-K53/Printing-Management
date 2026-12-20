/**
 * Unified Multi-Tenant IndexedDB Database (`prime_erp_offline_db`).
 *
 * Security & privacy invariants:
 * - Strictly partitioned by `companyId` via composite primary keys and indexes.
 * - NEVER stores passwords, raw session tokens, CSRF tokens, or Supabase secret keys.
 * - Preserves unsynchronized outbox entries across service worker / app updates.
 * - Supports structured transactions, tombstones for deletions, local-to-server ID maps,
 *   queued attachments, conflict records, and a token-free session snapshot for safe
 *   offline shell restoration.
 */
import {
  makeOfflineIdMapKey,
  makeOfflineRecordKey,
  OfflineOutboxItem,
  OfflineRecordSyncState,
  SyncEntityType,
} from './offlineSyncCore';

export const OFFLINE_DB_NAME = 'prime_erp_offline_db';
export const OFFLINE_DB_VERSION = 1;

const STORE_RECORDS = 'records';
const STORE_OUTBOX = 'outbox';
const STORE_SYNC_META = 'sync_meta';
const STORE_ID_MAP = 'id_map';
const STORE_ATTACHMENTS = 'attachments_outbox';
const STORE_CONFLICTS = 'conflicts';
const STORE_SESSION = 'session_snapshot';

export const OFFLINE_DB_CHANGED_EVENT = 'pms:offline-db-changed';

export interface OfflineRecord<T = Record<string, unknown>> {
  pk: string;
  companyId: number;
  entityType: SyncEntityType | string;
  recordId: string;
  serverId: number | string | null;
  localId: string | null;
  data: T;
  serverVersion: string | null;
  localVersion: number;
  updatedAt: string;
  syncedAt: string | null;
  deleted: boolean;
  syncState: OfflineRecordSyncState;
}

export interface OfflineSyncMeta {
  key: string;
  companyId: number;
  scope: string;
  cursor: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  recordCount: number;
}

export interface OfflineIdMapping {
  pk: string;
  companyId: number;
  entityType: string;
  localId: string;
  serverId: number;
  mappedAt: string;
}

export interface OfflineAttachmentOp {
  attachmentOpId: string;
  companyId: number;
  userId: number | null;
  entityType: string;
  entityId: number | string;
  localEntityId: string | null;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  blob: Blob | ArrayBuffer | string;
  notes: string | null;
  syncState: 'pending' | 'syncing' | 'failed' | 'dead_letter';
  attempts: number;
  nextRetryAt: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OfflineConflictRecord {
  conflictId: string;
  companyId: number;
  userId?: number | null;
  entityType: string;
  entityId: string;
  clientOpId: string;
  localPayload: Record<string, unknown>;
  serverPayload: Record<string, unknown>;
  conflictingFields: string[];
  baseVersion: string | null;
  serverVersion: string | null;
  reason: string;
  resolved: boolean;
  resolution?: 'keep_server' | 'keep_local';
  createdAt: string;
  resolvedAt?: string | null;
}

/** Token-free UI session snapshot for safe offline startup (no passwords or tokens). */
export interface OfflineSessionSnapshot {
  key: 'last_session';
  user: {
    id: number;
    username: string;
    email: string;
    displayName: string;
    mustChangePassword: boolean;
  };
  activeCompany: {
    id: number;
    slug: string;
    name: string;
    role: string;
  };
  companies: Array<{
    id: number;
    slug: string;
    name: string;
    legalName?: string;
    currencySymbol?: string;
    baseCurrency?: string;
    role: string;
    isDefault?: boolean;
  }>;
  permissions: string[];
  savedAt: string;
  expiresAt: string;
}

// Memory fallback strictly for headless Node/test environments without IndexedDB
const mem = {
  records: new Map<string, OfflineRecord<any>>(),
  outbox: new Map<string, OfflineOutboxItem>(),
  syncMeta: new Map<string, OfflineSyncMeta>(),
  idMap: new Map<string, OfflineIdMapping>(),
  attachments: new Map<string, OfflineAttachmentOp>(),
  conflicts: new Map<string, OfflineConflictRecord>(),
  session: null as OfflineSessionSnapshot | null,
};

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function notifyChanged(detail?: Record<string, unknown>): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(OFFLINE_DB_CHANGED_EVENT, { detail }));
  }
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openOfflineDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_RECORDS)) {
        const s = db.createObjectStore(STORE_RECORDS, { keyPath: 'pk' });
        s.createIndex('by_company', 'companyId', { unique: false });
        s.createIndex('by_company_entity', ['companyId', 'entityType'], { unique: false });
        s.createIndex('by_company_sync_state', ['companyId', 'syncState'], { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        const s = db.createObjectStore(STORE_OUTBOX, { keyPath: 'clientOpId' });
        s.createIndex('by_company', 'companyId', { unique: false });
        s.createIndex('by_company_state', ['companyId', 'syncState'], { unique: false });
        s.createIndex('by_created_at', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_SYNC_META)) {
        const s = db.createObjectStore(STORE_SYNC_META, { keyPath: 'key' });
        s.createIndex('by_company', 'companyId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_ID_MAP)) {
        const s = db.createObjectStore(STORE_ID_MAP, { keyPath: 'pk' });
        s.createIndex('by_company', 'companyId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_ATTACHMENTS)) {
        const s = db.createObjectStore(STORE_ATTACHMENTS, { keyPath: 'attachmentOpId' });
        s.createIndex('by_company', 'companyId', { unique: false });
        s.createIndex('by_company_state', ['companyId', 'syncState'], { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CONFLICTS)) {
        const s = db.createObjectStore(STORE_CONFLICTS, { keyPath: 'conflictId' });
        s.createIndex('by_company', 'companyId', { unique: false });
        s.createIndex('by_company_resolved', ['companyId', 'resolved'], { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_SESSION)) {
        db.createObjectStore(STORE_SESSION, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open offline database'));
    };
  });
  return dbPromise;
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

// ─── Records Store (tenant-partitioned) ──────────────────────────────────────

export async function putOfflineRecords<T extends Record<string, unknown>>(
  companyId: number,
  entityType: SyncEntityType | string,
  items: Array<{
    recordId: string | number;
    serverId?: number | string | null;
    localId?: string | null;
    data: T;
    serverVersion?: string | null;
    localVersion?: number;
    updatedAt?: string;
    syncedAt?: string | null;
    deleted?: boolean;
    syncState?: OfflineRecordSyncState;
  }>
): Promise<void> {
  if (!companyId || items.length === 0) return;
  const now = new Date().toISOString();
  const records: OfflineRecord<T>[] = items.map(item => ({
    pk: makeOfflineRecordKey(companyId, entityType, item.recordId),
    companyId: Number(companyId),
    entityType,
    recordId: String(item.recordId),
    serverId: item.serverId ?? null,
    localId: item.localId ?? null,
    data: item.data,
    serverVersion: item.serverVersion ?? null,
    localVersion: item.localVersion ?? 1,
    updatedAt: item.updatedAt || now,
    syncedAt: item.syncedAt === undefined ? now : item.syncedAt,
    deleted: Boolean(item.deleted),
    syncState: item.syncState || 'synced',
  }));

  if (!hasIndexedDb()) {
    for (const r of records) {
      const existing = mem.records.get(r.pk);
      // Never overwrite a local pending mutation with stale server snapshot data.
      if (existing && r.syncState === 'synced' && existing.syncState !== 'synced') continue;
      mem.records.set(r.pk, r);
    }
    notifyChanged({ entityType, companyId });
    return;
  }

  const db = await openOfflineDb();
  const tx = db.transaction(STORE_RECORDS, 'readwrite');
  const store = tx.objectStore(STORE_RECORDS);
  for (const r of records) {
    if (r.syncState === 'synced') {
      const existing = (await idbReq(store.get(r.pk)).catch(() => undefined)) as OfflineRecord | undefined;
      if (existing && existing.syncState !== 'synced') continue;
    }
    store.put(r);
  }
  await idbTxDone(tx);
  notifyChanged({ entityType, companyId });
}

export async function getOfflineRecord<T = Record<string, unknown>>(
  companyId: number,
  entityType: SyncEntityType | string,
  recordId: string | number
): Promise<OfflineRecord<T> | null> {
  const pk = makeOfflineRecordKey(companyId, entityType, recordId);
  if (!hasIndexedDb()) {
    const r = mem.records.get(pk);
    return r && r.companyId === Number(companyId) ? (r as OfflineRecord<T>) : null;
  }
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_RECORDS, 'readonly');
  const r = (await idbReq(tx.objectStore(STORE_RECORDS).get(pk))) as OfflineRecord<T> | undefined;
  return r && r.companyId === Number(companyId) ? r : null;
}

export async function listOfflineRecords<T = Record<string, unknown>>(
  companyId: number,
  entityType: SyncEntityType | string,
  options: { includeDeleted?: boolean } = {}
): Promise<Array<OfflineRecord<T>>> {
  const cid = Number(companyId);
  if (!cid) return [];
  let rows: OfflineRecord<T>[];
  if (!hasIndexedDb()) {
    rows = Array.from(mem.records.values()).filter(
      r => r.companyId === cid && r.entityType === entityType
    ) as OfflineRecord<T>[];
  } else {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_RECORDS, 'readonly');
    const idx = tx.objectStore(STORE_RECORDS).index('by_company_entity');
    rows = (await idbReq(idx.getAll(IDBKeyRange.only([cid, entityType])))) as OfflineRecord<T>[];
  }
  return rows.filter(r => r.companyId === cid && (options.includeDeleted || !r.deleted));
}

export async function deleteOfflineRecordPermanently(
  companyId: number,
  entityType: SyncEntityType | string,
  recordId: string | number
): Promise<void> {
  const pk = makeOfflineRecordKey(companyId, entityType, recordId);
  if (!hasIndexedDb()) {
    mem.records.delete(pk);
    notifyChanged({ entityType, companyId });
    return;
  }
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_RECORDS, 'readwrite');
  tx.objectStore(STORE_RECORDS).delete(pk);
  await idbTxDone(tx);
  notifyChanged({ entityType, companyId });
}

// ─── Outbox Store ────────────────────────────────────────────────────────────

export async function putOutboxItem(item: OfflineOutboxItem): Promise<void> {
  if (!hasIndexedDb()) {
    mem.outbox.set(item.clientOpId, { ...item });
    notifyChanged({ store: 'outbox', companyId: item.companyId });
    return;
  }
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_OUTBOX, 'readwrite');
  tx.objectStore(STORE_OUTBOX).put(item);
  await idbTxDone(tx);
  notifyChanged({ store: 'outbox', companyId: item.companyId });
}

export async function getOutboxItem(clientOpId: string): Promise<OfflineOutboxItem | null> {
  if (!hasIndexedDb()) {
    return mem.outbox.get(clientOpId) || null;
  }
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_OUTBOX, 'readonly');
  return ((await idbReq(tx.objectStore(STORE_OUTBOX).get(clientOpId))) as OfflineOutboxItem) || null;
}

export async function deleteOutboxItem(clientOpId: string): Promise<void> {
  if (!hasIndexedDb()) {
    mem.outbox.delete(clientOpId);
    notifyChanged({ store: 'outbox' });
    return;
  }
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_OUTBOX, 'readwrite');
  tx.objectStore(STORE_OUTBOX).delete(clientOpId);
  await idbTxDone(tx);
  notifyChanged({ store: 'outbox' });
}

export async function listOutboxItems(companyId: number): Promise<OfflineOutboxItem[]> {
  const cid = Number(companyId);
  if (!cid) return [];
  let rows: OfflineOutboxItem[];
  if (!hasIndexedDb()) {
    rows = Array.from(mem.outbox.values()).filter(o => o.companyId === cid);
  } else {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_OUTBOX, 'readonly');
    rows = (await idbReq(
      tx.objectStore(STORE_OUTBOX).index('by_company').getAll(IDBKeyRange.only(cid))
    )) as OfflineOutboxItem[];
  }
  return rows.filter(o => o.companyId === cid);
}

// ─── Sync Meta Store ─────────────────────────────────────────────────────────

export async function putSyncMeta(meta: OfflineSyncMeta): Promise<void> {
  if (!hasIndexedDb()) {
    mem.syncMeta.set(meta.key, { ...meta });
    return;
  }
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SYNC_META, 'readwrite');
  tx.objectStore(STORE_SYNC_META).put(meta);
  await idbTxDone(tx);
}

export async function getSyncMeta(companyId: number, scope: string): Promise<OfflineSyncMeta | null> {
  const key = `c${Number(companyId)}:${scope}`;
  if (!hasIndexedDb()) {
    return mem.syncMeta.get(key) || null;
  }
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SYNC_META, 'readonly');
  return ((await idbReq(tx.objectStore(STORE_SYNC_META).get(key))) as OfflineSyncMeta) || null;
}

// ─── Local-to-Server ID Map ──────────────────────────────────────────────────

export async function putIdMapping(
  companyId: number,
  entityType: string,
  localId: string,
  serverId: number
): Promise<void> {
  const entry: OfflineIdMapping = {
    pk: makeOfflineIdMapKey(companyId, entityType, localId),
    companyId: Number(companyId),
    entityType,
    localId,
    serverId: Number(serverId),
    mappedAt: new Date().toISOString(),
  };
  if (!hasIndexedDb()) {
    mem.idMap.set(entry.pk, entry);
    return;
  }
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_ID_MAP, 'readwrite');
  tx.objectStore(STORE_ID_MAP).put(entry);
  await idbTxDone(tx);
}

export async function listIdMappings(companyId: number): Promise<Map<string, number>> {
  const cid = Number(companyId);
  const map = new Map<string, number>();
  if (!cid) return map;
  let rows: OfflineIdMapping[];
  if (!hasIndexedDb()) {
    rows = Array.from(mem.idMap.values()).filter(m => m.companyId === cid);
  } else {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_ID_MAP, 'readonly');
    rows = (await idbReq(
      tx.objectStore(STORE_ID_MAP).index('by_company').getAll(IDBKeyRange.only(cid))
    )) as OfflineIdMapping[];
  }
  for (const r of rows) {
    if (r.companyId === cid) map.set(r.localId, r.serverId);
  }
  return map;
}

// ─── Attachments Outbox ──────────────────────────────────────────────────────

export async function putAttachmentOp(op: OfflineAttachmentOp): Promise<void> {
  if (!hasIndexedDb()) {
    mem.attachments.set(op.attachmentOpId, { ...op });
    notifyChanged({ store: 'attachments', companyId: op.companyId });
    return;
  }
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_ATTACHMENTS, 'readwrite');
  tx.objectStore(STORE_ATTACHMENTS).put(op);
  await idbTxDone(tx);
  notifyChanged({ store: 'attachments', companyId: op.companyId });
}

export async function deleteAttachmentOp(attachmentOpId: string): Promise<void> {
  if (!hasIndexedDb()) {
    mem.attachments.delete(attachmentOpId);
    notifyChanged({ store: 'attachments' });
    return;
  }
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_ATTACHMENTS, 'readwrite');
  tx.objectStore(STORE_ATTACHMENTS).delete(attachmentOpId);
  await idbTxDone(tx);
  notifyChanged({ store: 'attachments' });
}

export async function listAttachmentOps(companyId: number): Promise<OfflineAttachmentOp[]> {
  const cid = Number(companyId);
  if (!cid) return [];
  let rows: OfflineAttachmentOp[];
  if (!hasIndexedDb()) {
    rows = Array.from(mem.attachments.values()).filter(a => a.companyId === cid);
  } else {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_ATTACHMENTS, 'readonly');
    rows = (await idbReq(
      tx.objectStore(STORE_ATTACHMENTS).index('by_company').getAll(IDBKeyRange.only(cid))
    )) as OfflineAttachmentOp[];
  }
  return rows.filter(a => a.companyId === cid);
}

// ─── Conflicts Store ─────────────────────────────────────────────────────────

export async function putConflictRecord(conflict: OfflineConflictRecord): Promise<void> {
  if (!hasIndexedDb()) {
    mem.conflicts.set(conflict.conflictId, { ...conflict });
    notifyChanged({ store: 'conflicts', companyId: conflict.companyId });
    return;
  }
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_CONFLICTS, 'readwrite');
  tx.objectStore(STORE_CONFLICTS).put(conflict);
  await idbTxDone(tx);
  notifyChanged({ store: 'conflicts', companyId: conflict.companyId });
}

export async function listConflicts(
  companyId: number,
  unresolvedOnly = false,
  userId?: number | null
): Promise<OfflineConflictRecord[]> {
  const cid = Number(companyId);
  if (!cid) return [];
  let rows: OfflineConflictRecord[];
  if (!hasIndexedDb()) {
    rows = Array.from(mem.conflicts.values()).filter(c => c.companyId === cid);
  } else {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_CONFLICTS, 'readonly');
    rows = (await idbReq(
      tx.objectStore(STORE_CONFLICTS).index('by_company').getAll(IDBKeyRange.only(cid))
    )) as OfflineConflictRecord[];
  }
  return rows.filter(
    c =>
      c.companyId === cid &&
      (!unresolvedOnly || !c.resolved) &&
      matchesOwner(c.userId, userId)
  );
}

// ─── Token-Free Offline Session Snapshot ─────────────────────────────────────

const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

export async function saveOfflineSessionSnapshot(
  snapshot: Omit<OfflineSessionSnapshot, 'key' | 'savedAt' | 'expiresAt'>
): Promise<void> {
  const now = Date.now();
  const entry: OfflineSessionSnapshot = {
    key: 'last_session',
    user: snapshot.user,
    activeCompany: snapshot.activeCompany,
    companies: snapshot.companies,
    permissions: snapshot.permissions,
    savedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + SESSION_MAX_AGE_MS).toISOString(),
  };
  if (!hasIndexedDb()) {
    mem.session = entry;
    return;
  }
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SESSION, 'readwrite');
  tx.objectStore(STORE_SESSION).put(entry);
  await idbTxDone(tx);
}

export async function loadOfflineSessionSnapshot(): Promise<OfflineSessionSnapshot | null> {
  let entry: OfflineSessionSnapshot | null = null;
  if (!hasIndexedDb()) {
    entry = mem.session;
  } else {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_SESSION, 'readonly');
    entry =
      ((await idbReq(tx.objectStore(STORE_SESSION).get('last_session'))) as OfflineSessionSnapshot) ||
      null;
  }
  if (!entry) return null;
  if (new Date(entry.expiresAt).getTime() < Date.now()) {
    await clearOfflineSessionSnapshot().catch(() => undefined);
    return null;
  }
  return entry;
}

export async function clearOfflineSessionSnapshot(): Promise<void> {
  if (!hasIndexedDb()) {
    mem.session = null;
    return;
  }
  const db = await openOfflineDb();
  const tx = db.transaction(STORE_SESSION, 'readwrite');
  tx.objectStore(STORE_SESSION).clear();
  await idbTxDone(tx);
}

// ─── Tenant Isolation & Logout Cleanup ───────────────────────────────────────

function matchesOwner(itemUserId: number | null | undefined, filterUserId: number | null | undefined): boolean {
  if (filterUserId == null) return true;
  if (itemUserId == null) return false;
  return Number(itemUserId) === Number(filterUserId);
}

/**
 * Removes locally stored offline data for a specific tenant (or all tenants).
 * When `userId` is provided alongside `includeOutbox: true`, only that user's
 * queued outbox/attachment/conflict records are removed so another user's pending
 * work on a shared device is never discarded. When `includeOutbox: false`, pending
 * outbox, attachment, and conflict records are preserved safely across logout.
 */
export async function clearOfflineData(options?: {
  companyId?: number;
  userId?: number | null;
  includeOutbox?: boolean;
}): Promise<void> {
  const cid = options?.companyId;
  const uid = options?.userId ?? null;
  const includeOutbox = options?.includeOutbox ?? true;

  if (!hasIndexedDb()) {
    if (cid == null) {
      mem.records.clear();
      mem.syncMeta.clear();
      mem.idMap.clear();
      if (includeOutbox) {
        if (uid == null) {
          mem.outbox.clear();
          mem.attachments.clear();
          mem.conflicts.clear();
        } else {
          for (const [k, v] of mem.outbox) if (matchesOwner(v.userId, uid)) mem.outbox.delete(k);
          for (const [k, v] of mem.attachments) if (matchesOwner(v.userId, uid)) mem.attachments.delete(k);
          for (const [k, v] of mem.conflicts) if (matchesOwner(v.userId, uid)) mem.conflicts.delete(k);
        }
      }
    } else {
      for (const [k, v] of mem.records) if (v.companyId === cid) mem.records.delete(k);
      for (const [k, v] of mem.syncMeta) if (v.companyId === cid) mem.syncMeta.delete(k);
      for (const [k, v] of mem.idMap) if (v.companyId === cid) mem.idMap.delete(k);
      if (includeOutbox) {
        for (const [k, v] of mem.outbox) {
          if (v.companyId === cid && matchesOwner(v.userId, uid)) mem.outbox.delete(k);
        }
        for (const [k, v] of mem.attachments) {
          if (v.companyId === cid && matchesOwner(v.userId, uid)) mem.attachments.delete(k);
        }
        for (const [k, v] of mem.conflicts) {
          if (v.companyId === cid && matchesOwner(v.userId, uid)) mem.conflicts.delete(k);
        }
      }
    }
    notifyChanged({ cleared: true });
    return;
  }

  const db = await openOfflineDb();
  const baseStores = [STORE_RECORDS, STORE_SYNC_META, STORE_ID_MAP];
  const storeNames = includeOutbox
    ? [...baseStores, STORE_OUTBOX, STORE_ATTACHMENTS, STORE_CONFLICTS]
    : baseStores;

  const tx = db.transaction(storeNames, 'readwrite');
  for (const name of storeNames) {
    const store = tx.objectStore(name);
    const isOwnerScoped =
      (name === STORE_OUTBOX || name === STORE_ATTACHMENTS || name === STORE_CONFLICTS) && uid != null;

    if (cid == null && !isOwnerScoped) {
      store.clear();
    } else if (isOwnerScoped) {
      const rows = (cid == null
        ? await idbReq(store.getAll())
        : await idbReq(store.index('by_company').getAll(IDBKeyRange.only(cid)))) as Array<{
        userId?: number | null;
        clientOpId?: string;
        attachmentOpId?: string;
        conflictId?: string;
      }>;
      for (const row of rows) {
        if (matchesOwner(row.userId, uid)) {
          const pk =
            name === STORE_OUTBOX
              ? row.clientOpId
              : name === STORE_ATTACHMENTS
              ? row.attachmentOpId
              : row.conflictId;
          if (pk) store.delete(pk);
        }
      }
    } else {
      const idx = store.index('by_company');
      const keys = await idbReq(idx.getAllKeys(IDBKeyRange.only(cid)));
      for (const k of keys) store.delete(k);
    }
  }
  await idbTxDone(tx);
  notifyChanged({ cleared: true, companyId: cid });
}

export async function getOfflineSummaryCounts(
  companyId: number,
  userId?: number | null
): Promise<{
  pendingOutbox: number;
  failedOutbox: number;
  deadLetterOutbox: number;
  conflicts: number;
  pendingAttachments: number;
  cachedRecords: number;
}> {
  const cid = Number(companyId);
  if (!cid) {
    return {
      pendingOutbox: 0,
      failedOutbox: 0,
      deadLetterOutbox: 0,
      conflicts: 0,
      pendingAttachments: 0,
      cachedRecords: 0,
    };
  }
  const [rawOutbox, conflicts, rawAttachments] = await Promise.all([
    listOutboxItems(cid),
    listConflicts(cid, true, userId),
    listAttachmentOps(cid),
  ]);
  const outbox = rawOutbox.filter(o => matchesOwner(o.userId, userId));
  const attachments = rawAttachments.filter(a => matchesOwner(a.userId, userId));
  let cachedRecords = 0;
  if (!hasIndexedDb()) {
    cachedRecords = Array.from(mem.records.values()).filter(r => r.companyId === cid && !r.deleted).length;
  } else {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_RECORDS, 'readonly');
    cachedRecords = await idbReq(
      tx.objectStore(STORE_RECORDS).index('by_company').count(IDBKeyRange.only(cid))
    );
  }
  return {
    pendingOutbox: outbox.filter(o => o.syncState === 'pending' || o.syncState === 'syncing').length,
    failedOutbox: outbox.filter(o => o.syncState === 'failed').length,
    deadLetterOutbox: outbox.filter(o => o.syncState === 'dead_letter').length,
    conflicts: conflicts.length,
    pendingAttachments: attachments.filter(a => a.syncState !== 'dead_letter').length,
    cachedRecords,
  };
}
