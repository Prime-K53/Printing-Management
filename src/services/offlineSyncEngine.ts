/**
 * Offline-First Background Synchronization Engine.
 *
 * Coordinates:
 * - Real server reachability checks (`/api/sync/ping` — never trusts `navigator.onLine` alone)
 * - Incremental tenant-scoped IndexedDB hydration (`GET /api/sync/snapshot`)
 * - Dependency-ordered, idempotent outbox flushing (`POST /api/sync/batch`)
 * - Temporary-ID to server-ID mapping across queued creates, updates, deletes & attachments
 * - Conflict record storage & user-guided resolution (`keep_server` / `keep_local`)
 * - Exponential backoff with jitter & dead-letter isolation
 * - Existing delivery outbox flushing (`flushDeliverySyncQueue`)
 * - Strict tenant guard: only syncs items matching the currently active `companyId`
 */
import { ApiError, getActiveCompanyHeaderId, getAuthHeaders, requestJson } from './http';
import {
  deleteAttachmentOp,
  deleteOfflineRecordPermanently,
  deleteOutboxItem,
  getOfflineRecord,
  getOfflineSummaryCounts,
  getSyncMeta,
  listAttachmentOps,
  listConflicts,
  listIdMappings,
  listOutboxItems,
  OfflineAttachmentOp,
  OfflineConflictRecord,
  putAttachmentOp,
  putConflictRecord,
  putIdMapping,
  putOfflineRecords,
  putOutboxItem,
  putSyncMeta,
} from './offlineDb';
import {
  applyIdMapToPayload,
  computeRetryDelayMs,
  makeTempLocalId,
  MAX_SYNC_ATTEMPTS,
  OfflineOutboxItem,
  orderOutboxOperations,
  SyncEntityType,
} from './offlineSyncCore';
import { flushDeliverySyncQueue, listDeliveryOutbox } from './deliveryOfflineSync';
import { emitAccountingUpdated } from './accountingApi';

export type SyncUiState =
  | 'online'
  | 'offline'
  | 'syncing'
  | 'pending'
  | 'error'
  | 'conflict'
  | 'synced';

export interface SyncStatusSnapshot {
  state: SyncUiState;
  reachable: boolean;
  browserOnline: boolean;
  syncing: boolean;
  pendingCount: number;
  failedCount: number;
  deadLetterCount: number;
  conflictCount: number;
  attachmentPendingCount: number;
  deliveryPendingCount: number;
  cachedRecordsCount: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  message: string;
}

export const SYNC_STATUS_EVENT = 'pms:offline-sync-status';

let inFlightSync: Promise<SyncStatusSnapshot> | null = null;
let inFlightPing: Promise<boolean> | null = null;
let lastReachable = true;
let lastSyncedAt: string | null = null;
let lastError: string | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let lastSnapshot: SyncStatusSnapshot = {
  state: 'online',
  reachable: true,
  browserOnline: typeof navigator === 'undefined' ? true : navigator.onLine,
  syncing: false,
  pendingCount: 0,
  failedCount: 0,
  deadLetterCount: 0,
  conflictCount: 0,
  attachmentPendingCount: 0,
  deliveryPendingCount: 0,
  cachedRecordsCount: 0,
  lastSyncedAt: null,
  lastError: null,
  message: 'Online — Offline changes: 0',
};

function emitStatus(next: SyncStatusSnapshot): SyncStatusSnapshot {
  lastSnapshot = next;
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(SYNC_STATUS_EVENT, { detail: next }));
  }
  return next;
}

export function getSyncStatusSnapshot(): SyncStatusSnapshot {
  return lastSnapshot;
}

export function subscribeSyncStatus(listener: (snap: SyncStatusSnapshot) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (ev: Event) => {
    listener((ev as CustomEvent<SyncStatusSnapshot>).detail);
  };
  window.addEventListener(SYNC_STATUS_EVENT, handler);
  listener(lastSnapshot);
  return () => window.removeEventListener(SYNC_STATUS_EVENT, handler);
}

/**
 * Verifies actual backend/Supabase reachability rather than trusting `navigator.onLine`.
 * Coalesces overlapping checks so concurrent callers share one probe instead of aborting.
 */
export async function checkServerReachability(timeoutMs = 8000): Promise<boolean> {
  if (typeof fetch !== 'function') return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    lastReachable = false;
    return false;
  }
  if (inFlightPing) return inFlightPing;

  inFlightPing = (async () => {
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), timeoutMs) : null;
    try {
      const res = await fetch('/api/sync/ping', {
        method: 'GET',
        cache: 'no-store',
        signal: ac?.signal,
      });
      lastReachable = res.ok;
      return res.ok;
    } catch {
      lastReachable = false;
      return false;
    } finally {
      if (timer) clearTimeout(timer);
      inFlightPing = null;
    }
  })();

  return inFlightPing;
}

export async function computeSyncStatus(
  companyId: number,
  overrides: Partial<Pick<SyncStatusSnapshot, 'syncing' | 'reachable'>> = {}
): Promise<SyncStatusSnapshot> {
  const browserOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
  const reachable = overrides.reachable ?? (browserOnline && lastReachable);
  const syncing = overrides.syncing ?? Boolean(inFlightSync);

  const [counts, deliveryOps] = await Promise.all([
    getOfflineSummaryCounts(companyId),
    listDeliveryOutbox(companyId).catch(() => []),
  ]);

  const deliveryPending = deliveryOps.filter(o => o.syncState === 'pending' || o.syncState === 'syncing').length;
  const deliveryFailed = deliveryOps.filter(o => o.syncState === 'failed').length;

  const pendingCount = counts.pendingOutbox + counts.pendingAttachments + deliveryPending;
  const failedCount = counts.failedOutbox + deliveryFailed;
  const deadLetterCount = counts.deadLetterOutbox;
  const conflictCount = counts.conflicts;

  let state: SyncUiState = 'online';
  let message = 'Online — Offline changes: 0';

  if (syncing) {
    state = 'syncing';
    message = 'Synchronizing your changes...';
  } else if (!reachable || !browserOnline) {
    state = 'offline';
    message =
      pendingCount > 0
        ? `You are working offline. ${pendingCount} change${pendingCount === 1 ? '' : 's'} saved on this device.`
        : 'You are working offline. Changes are saved on this device.';
  } else if (conflictCount > 0) {
    state = 'conflict';
    message = `${conflictCount} conflict${conflictCount === 1 ? '' : 's'} need review. Your local data is preserved.`;
  } else if (failedCount > 0 || deadLetterCount > 0) {
    state = 'error';
    message = 'Some changes could not synchronize. Your local data is preserved.';
  } else if (pendingCount > 0) {
    state = 'pending';
    message = `${pendingCount} change${pendingCount === 1 ? '' : 's'} waiting to synchronize.`;
  } else if (lastSyncedAt) {
    state = 'synced';
    message = 'All changes synchronized successfully.';
  }

  return emitStatus({
    state,
    reachable,
    browserOnline,
    syncing,
    pendingCount,
    failedCount,
    deadLetterCount,
    conflictCount,
    attachmentPendingCount: counts.pendingAttachments,
    deliveryPendingCount: deliveryPending,
    cachedRecordsCount: counts.cachedRecords,
    lastSyncedAt,
    lastError,
    message,
  });
}

export interface PendingLogoutSummary {
  pendingRecords: number;
  failedRecords: number;
  deadLetterRecords: number;
  pendingAttachments: number;
  pendingDeliveries: number;
  conflicts: number;
  totalPending: number;
}

/**
 * Counts unsynchronized records belonging to the authenticated user & active tenant
 * so logout can warn clearly and prevent accidental data loss.
 */
export async function getPendingLogoutSummary(
  companyId: number | null | undefined,
  userId: number | null | undefined
): Promise<PendingLogoutSummary> {
  if (!companyId) {
    return {
      pendingRecords: 0,
      failedRecords: 0,
      deadLetterRecords: 0,
      pendingAttachments: 0,
      pendingDeliveries: 0,
      conflicts: 0,
      totalPending: 0,
    };
  }
  const [counts, deliveryOps] = await Promise.all([
    getOfflineSummaryCounts(companyId, userId ?? null),
    listDeliveryOutbox(companyId, userId ?? null).catch(() => []),
  ]);
  const pendingDeliveries = deliveryOps.filter(
    o => o.syncState === 'pending' || o.syncState === 'syncing' || o.syncState === 'failed'
  ).length;
  const totalPending =
    counts.pendingOutbox +
    counts.failedOutbox +
    counts.deadLetterOutbox +
    counts.pendingAttachments +
    pendingDeliveries +
    counts.conflicts;

  return {
    pendingRecords: counts.pendingOutbox,
    failedRecords: counts.failedOutbox,
    deadLetterRecords: counts.deadLetterOutbox,
    pendingAttachments: counts.pendingAttachments,
    pendingDeliveries,
    conflicts: counts.conflicts,
    totalPending,
  };
}

/**
 * Aggregates unsynchronized records belonging to the authenticated user across
 * all companies they have access to, so switching tenants before logout never
 * hides pending offline work.
 */
export async function getPendingLogoutSummaryAcrossCompanies(
  companyIds: Array<number | null | undefined>,
  userId: number | null | undefined
): Promise<PendingLogoutSummary> {
  const uniqueIds = Array.from(
    new Set(companyIds.map(id => Number(id)).filter(id => Number.isFinite(id) && id > 0))
  );
  if (uniqueIds.length === 0) {
    return getPendingLogoutSummary(null, userId);
  }
  const summaries = await Promise.all(uniqueIds.map(cid => getPendingLogoutSummary(cid, userId)));
  return summaries.reduce<PendingLogoutSummary>(
    (acc, s) => ({
      pendingRecords: acc.pendingRecords + s.pendingRecords,
      failedRecords: acc.failedRecords + s.failedRecords,
      deadLetterRecords: acc.deadLetterRecords + s.deadLetterRecords,
      pendingAttachments: acc.pendingAttachments + s.pendingAttachments,
      pendingDeliveries: acc.pendingDeliveries + s.pendingDeliveries,
      conflicts: acc.conflicts + s.conflicts,
      totalPending: acc.totalPending + s.totalPending,
    }),
    {
      pendingRecords: 0,
      failedRecords: 0,
      deadLetterRecords: 0,
      pendingAttachments: 0,
      pendingDeliveries: 0,
      conflicts: 0,
      totalPending: 0,
    }
  );
}

function scheduleRetry(companyId: number, userId: number | null, delayMs: number): void {
  if (typeof window === 'undefined') return;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void runFullSyncCycle(companyId, userId);
  }, delayMs);
}

// ─── Local-First Mutation Queue Helpers ──────────────────────────────────────

export async function queueOfflineCreate(params: {
  companyId: number;
  userId?: number | null;
  entityType: SyncEntityType;
  opType: string;
  payload: Record<string, unknown>;
  dependsOnClientOpId?: string | null;
}): Promise<{ localId: string; clientOpId: string }> {
  const localId = makeTempLocalId('local');
  const clientOpId = makeTempLocalId('op');
  const now = new Date().toISOString();

  await putOfflineRecords(params.companyId, params.entityType, [
    {
      recordId: localId,
      localId,
      serverId: null,
      data: { ...params.payload, id: localId, _offlinePending: true },
      serverVersion: null,
      localVersion: 1,
      updatedAt: now,
      syncedAt: null,
      deleted: false,
      syncState: 'pending_create',
    },
  ]);

  const item: OfflineOutboxItem = {
    clientOpId,
    companyId: params.companyId,
    userId: params.userId ?? null,
    entityType: params.entityType,
    opType: params.opType,
    localId,
    entityId: localId,
    dependsOnClientOpId: params.dependsOnClientOpId ?? null,
    baseVersion: null,
    baseSnapshot: null,
    capturedAt: now,
    payload: params.payload,
    syncState: 'pending',
    attempts: 0,
    nextRetryAt: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  };
  await putOutboxItem(item);
  await computeSyncStatus(params.companyId);

  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    void runFullSyncCycle(params.companyId, params.userId ?? null);
  }
  return { localId, clientOpId };
}

export async function queueOfflineUpdate(params: {
  companyId: number;
  userId?: number | null;
  entityType: SyncEntityType;
  opType: string;
  entityId: number | string;
  patch: Record<string, unknown>;
  baseVersion?: string | null;
  baseSnapshot?: Record<string, unknown> | null;
}): Promise<{ clientOpId: string }> {
  const clientOpId = makeTempLocalId('op');
  const now = new Date().toISOString();
  const existing = await getOfflineRecord(params.companyId, params.entityType, params.entityId);

  const baseVersion = params.baseVersion ?? existing?.serverVersion ?? existing?.updatedAt ?? null;
  const baseSnapshot =
    params.baseSnapshot ??
    (existing?.data && typeof existing.data === 'object' ? { ...existing.data } : null);

  await putOfflineRecords(params.companyId, params.entityType, [
    {
      recordId: params.entityId,
      serverId: existing?.serverId ?? (typeof params.entityId === 'number' ? params.entityId : null),
      localId: existing?.localId ?? null,
      data: { ...(existing?.data || {}), ...params.patch, id: params.entityId, _offlinePending: true },
      serverVersion: baseVersion,
      localVersion: (existing?.localVersion ?? 0) + 1,
      updatedAt: now,
      syncedAt: existing?.syncedAt ?? null,
      deleted: false,
      syncState: existing?.syncState === 'pending_create' ? 'pending_create' : 'pending_update',
    },
  ]);

  await putOutboxItem({
    clientOpId,
    companyId: params.companyId,
    userId: params.userId ?? null,
    entityType: params.entityType,
    opType: params.opType,
    localId: null,
    entityId: params.entityId,
    dependsOnClientOpId: null,
    baseVersion,
    baseSnapshot,
    capturedAt: now,
    payload: params.patch,
    syncState: 'pending',
    attempts: 0,
    nextRetryAt: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  });
  await computeSyncStatus(params.companyId);

  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    void runFullSyncCycle(params.companyId, params.userId ?? null);
  }
  return { clientOpId };
}

export async function queueOfflineDelete(params: {
  companyId: number;
  userId?: number | null;
  entityType: SyncEntityType;
  opType: string;
  entityId: number | string;
}): Promise<{ clientOpId: string }> {
  const clientOpId = makeTempLocalId('op');
  const now = new Date().toISOString();
  const existing = await getOfflineRecord(params.companyId, params.entityType, params.entityId);

  // Mark as tombstone locally so it never flashes back before server deletion confirms.
  await putOfflineRecords(params.companyId, params.entityType, [
    {
      recordId: params.entityId,
      serverId: existing?.serverId ?? (typeof params.entityId === 'number' ? params.entityId : null),
      localId: existing?.localId ?? null,
      data: existing?.data ?? { id: params.entityId },
      serverVersion: existing?.serverVersion ?? null,
      localVersion: (existing?.localVersion ?? 0) + 1,
      updatedAt: now,
      syncedAt: existing?.syncedAt ?? null,
      deleted: true,
      syncState: 'pending_delete',
    },
  ]);

  await putOutboxItem({
    clientOpId,
    companyId: params.companyId,
    userId: params.userId ?? null,
    entityType: params.entityType,
    opType: params.opType,
    localId: null,
    entityId: params.entityId,
    dependsOnClientOpId: null,
    baseVersion: existing?.serverVersion ?? null,
    capturedAt: now,
    payload: {},
    syncState: 'pending',
    attempts: 0,
    nextRetryAt: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  });
  await computeSyncStatus(params.companyId);

  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    void runFullSyncCycle(params.companyId, params.userId ?? null);
  }
  return { clientOpId };
}

const ALLOWED_ATTACHMENT_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export async function queueOfflineAttachment(params: {
  companyId: number;
  userId?: number | null;
  entityType: string;
  entityId: number | string;
  file: File;
  notes?: string;
}): Promise<OfflineAttachmentOp> {
  if (params.file.size > MAX_ATTACHMENT_BYTES) {
    throw new Error('File exceeds the 10 MB attachment limit.');
  }
  if (params.file.type && !ALLOWED_ATTACHMENT_TYPES.has(params.file.type)) {
    throw new Error('Unsupported file type. Allowed: PDF, PNG, JPEG, DOC, DOCX.');
  }
  const now = new Date().toISOString();
  const isLocal = typeof params.entityId === 'string' && params.entityId.startsWith('local_');
  const op: OfflineAttachmentOp = {
    attachmentOpId: makeTempLocalId('att'),
    companyId: params.companyId,
    userId: params.userId ?? null,
    entityType: params.entityType,
    entityId: params.entityId,
    localEntityId: isLocal ? String(params.entityId) : null,
    fileName: params.file.name,
    contentType: params.file.type || 'application/octet-stream',
    sizeBytes: params.file.size,
    blob: params.file,
    notes: params.notes ?? null,
    syncState: 'pending',
    attempts: 0,
    nextRetryAt: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  };
  await putAttachmentOp(op);
  await computeSyncStatus(params.companyId);

  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    void runFullSyncCycle(params.companyId, params.userId ?? null);
  }
  return op;
}

// ─── Hydration (Incremental Delta Pull) ──────────────────────────────────────

export async function hydrateTenantOfflineStore(
  companyId: number,
  forceFull = false
): Promise<{ updatedRecords: number; serverTime: string } | null> {
  if (!companyId) return null;
  const meta = forceFull ? null : await getSyncMeta(companyId, 'snapshot');
  const qs = meta?.cursor ? `?since=${encodeURIComponent(meta.cursor)}` : '';
  const snap = await requestJson<{
    companyId: number;
    serverTime: string;
    incremental: boolean;
    domains: Record<string, Array<Record<string, any>>>;
  }>(`/api/sync/snapshot${qs}`, { method: 'GET' });

  // Strict tenant verification — never store a snapshot belonging to another company.
  if (Number(snap.companyId) !== Number(companyId)) {
    throw new Error('Tenant mismatch detected on sync snapshot');
  }

  let updatedRecords = 0;
  for (const [entityType, rows] of Object.entries(snap.domains || {})) {
    if (!Array.isArray(rows) || rows.length === 0) continue;
    await putOfflineRecords(
      companyId,
      entityType,
      rows.map(row => ({
        recordId: String(row.id),
        serverId: row.id,
        localId: null,
        data: row,
        serverVersion: typeof row.updatedAt === 'string' ? row.updatedAt : null,
        localVersion: 1,
        updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : snap.serverTime,
        syncedAt: snap.serverTime,
        deleted: false,
        syncState: 'synced',
      }))
    );
    updatedRecords += rows.length;
  }

  await putSyncMeta({
    key: `c${companyId}:snapshot`,
    companyId,
    scope: 'snapshot',
    cursor: snap.serverTime,
    lastSyncedAt: snap.serverTime,
    lastError: null,
    recordCount: updatedRecords,
  });

  lastReachable = true;
  lastSyncedAt = snap.serverTime;
  return { updatedRecords, serverTime: snap.serverTime };
}

// ─── Outbox & Attachment Flush ───────────────────────────────────────────────

const ATTACHMENT_UPLOAD_TIMEOUT_MS = 45_000;
const SYNC_BATCH_TIMEOUT_MS = 25_000;
const MAX_SYNC_BATCHES_PER_CYCLE = 20;

async function flushQueuedAttachments(
  companyId: number,
  userId?: number | null
): Promise<{ uploaded: number; failed: number; authAborted: boolean; retryDelayMs: number }> {
  const ops = await listAttachmentOps(companyId);
  const idMap = await listIdMappings(companyId);
  let uploaded = 0;
  let failed = 0;
  let authAborted = false;
  let retryDelayMs = 3000;
  const now = Date.now();

  for (const op of ops) {
    if (op.syncState === 'dead_letter') continue;
    if (op.nextRetryAt && op.nextRetryAt > now) continue;
    if (userId != null && (op.userId == null || Number(op.userId) !== Number(userId))) continue;

    // Resolve parent entity ID if it was created offline
    let targetId: string | number = op.entityId;
    if (op.localEntityId && idMap.has(op.localEntityId)) {
      targetId = idMap.get(op.localEntityId)!;
    } else if (typeof targetId === 'string' && targetId.startsWith('local_')) {
      continue; // Wait until parent record syncs and maps its server ID
    }

    await putAttachmentOp({ ...op, syncState: 'syncing', attempts: op.attempts + 1, updatedAt: new Date().toISOString() });
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), ATTACHMENT_UPLOAD_TIMEOUT_MS) : null;
    try {
      const qs = new URLSearchParams({
        fileName: op.fileName,
        contentType: op.contentType,
        entityType: op.entityType,
        entityId: String(targetId),
        ...(op.notes ? { notes: op.notes } : {}),
      });
      const res = await fetch(`/api/uploads?${qs.toString()}`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          ...getAuthHeaders('POST'),
          'Content-Type': op.contentType || 'application/octet-stream',
          'Idempotency-Key': op.attachmentOpId,
        },
        body: op.blob as BodyInit,
        signal: ac?.signal,
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          await putAttachmentOp({
            ...op,
            syncState: 'pending',
            nextRetryAt: null,
            lastError: 'Sign in again to resume attachment upload',
            updatedAt: new Date().toISOString(),
          });
          authAborted = true;
          break;
        }
        const body = await res.json().catch(() => ({}));
        const permanent = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
        const attempts = op.attempts + 1;
        const delay = computeRetryDelayMs(attempts);
        if (!permanent && attempts < MAX_SYNC_ATTEMPTS) {
          retryDelayMs = Math.max(retryDelayMs, delay);
        }
        await putAttachmentOp({
          ...op,
          syncState: permanent || attempts >= MAX_SYNC_ATTEMPTS ? 'dead_letter' : 'failed',
          attempts,
          nextRetryAt: permanent ? null : Date.now() + delay,
          lastError: (body as any)?.error || `Upload failed (${res.status})`,
          updatedAt: new Date().toISOString(),
        });
        failed += 1;
      } else {
        await deleteAttachmentOp(op.attachmentOpId);
        uploaded += 1;
      }
    } catch (err: any) {
      const attempts = op.attempts + 1;
      const delay = computeRetryDelayMs(attempts);
      if (attempts < MAX_SYNC_ATTEMPTS) {
        retryDelayMs = Math.max(retryDelayMs, delay);
      }
      await putAttachmentOp({
        ...op,
        syncState: attempts >= MAX_SYNC_ATTEMPTS ? 'dead_letter' : 'failed',
        attempts,
        nextRetryAt: attempts >= MAX_SYNC_ATTEMPTS ? null : Date.now() + delay,
        lastError: err?.name === 'AbortError' ? 'Upload timed out — will retry' : err?.message || 'Network interrupted during upload',
        updatedAt: new Date().toISOString(),
      });
      failed += 1;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return { uploaded, failed, authAborted, retryDelayMs };
}

/**
 * Main single-flight synchronization cycle for the active authenticated tenant.
 */
export async function runFullSyncCycle(
  companyId: number,
  userId?: number | null
): Promise<SyncStatusSnapshot> {
  if (!companyId) return lastSnapshot;

  // Never sync a tenant that does not match the active tab session header.
  const activeHeader = getActiveCompanyHeaderId();
  if (activeHeader && Number(activeHeader) !== Number(companyId)) {
    return computeSyncStatus(companyId);
  }

  if (inFlightSync) return inFlightSync;

  const runInner = async (): Promise<SyncStatusSnapshot> => {
    let shouldScheduleRetry = false;
    let maxBackoffMs = 3000;
    let anyApplied = false;
    let cycleError: string | null = null;
    let authAborted = false;

    try {
      const reachable = await checkServerReachability();
      if (!reachable) {
        return await computeSyncStatus(companyId, { syncing: false, reachable: false });
      }

      await computeSyncStatus(companyId, { syncing: true, reachable: true });

      // 1. Flush generic unified outbox in dependency order across multiple batches for large queues
      for (let batchIdx = 0; batchIdx < MAX_SYNC_BATCHES_PER_CYCLE; batchIdx++) {
        const rawOutbox = await listOutboxItems(companyId);
        const now = Date.now();
        const eligible = orderOutboxOperations(
          rawOutbox.filter(
            op =>
              (op.syncState === 'pending' || op.syncState === 'failed' || op.syncState === 'syncing') &&
              (!op.nextRetryAt || op.nextRetryAt <= now) &&
              (userId == null || (op.userId != null && Number(op.userId) === Number(userId)))
          )
        );
        if (eligible.length === 0) break;

        const idMap = await listIdMappings(companyId);
        const batch = eligible.slice(0, 50);
        for (const op of batch) {
          await putOutboxItem({
            ...op,
            syncState: 'syncing',
            attempts: op.attempts + 1,
            updatedAt: new Date().toISOString(),
          });
        }

        const preparedOps = batch.map(op => {
          const resolvedEntityId =
            typeof op.entityId === 'string' && idMap.has(op.entityId)
              ? idMap.get(op.entityId)!
              : op.entityId;
          return {
            clientOpId: op.clientOpId,
            entityType: op.entityType,
            opType: op.opType,
            localId: op.localId,
            entityId: resolvedEntityId,
            baseVersion: op.baseVersion,
            baseSnapshot: op.baseSnapshot ?? null,
            capturedAt: op.capturedAt,
            payload: applyIdMapToPayload(op.payload, idMap),
          };
        });

        let batchProgressed = false;
        const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ac ? setTimeout(() => ac.abort(), SYNC_BATCH_TIMEOUT_MS) : null;
        try {
          const res = await requestJson<{
            results: Array<{
              clientOpId: string;
              entityType: string;
              opType: string;
              localId?: string | null;
              entityId?: number | string | null;
              serverId?: number | null;
              serverVersion?: string | null;
              status: 'applied' | 'duplicate_replayed' | 'conflict' | 'rejected';
              conflictingFields?: string[];
              serverRecord?: Record<string, unknown> | null;
              code?: string;
              error?: string;
            }>;
            idMap: Record<string, number>;
            serverTime: string;
          }>('/api/sync/batch', {
            method: 'POST',
            body: JSON.stringify({ operations: preparedOps }),
            signal: ac?.signal,
          });

          lastReachable = true;
          for (const [loc, srv] of Object.entries(res.idMap || {})) {
            idMap.set(loc, Number(srv));
          }

          const resById = new Map(res.results.map(r => [r.clientOpId, r]));
          for (const op of batch) {
            const r = resById.get(op.clientOpId);
            if (!r) {
              await putOutboxItem({ ...op, syncState: 'pending', updatedAt: new Date().toISOString() });
              continue;
            }

            if (r.status === 'applied' || r.status === 'duplicate_replayed') {
              anyApplied = true;
              batchProgressed = true;
              if (op.localId && r.serverId) {
                await putIdMapping(companyId, op.entityType, op.localId, r.serverId);
                await deleteOfflineRecordPermanently(companyId, op.entityType, op.localId);
              }
              if (op.opType.endsWith('.delete') && r.serverId) {
                await deleteOfflineRecordPermanently(companyId, op.entityType, r.serverId);
              } else if (r.serverId && r.serverRecord) {
                await putOfflineRecords(companyId, op.entityType, [
                  {
                    recordId: String(r.serverId),
                    serverId: r.serverId,
                    localId: op.localId ?? null,
                    data: r.serverRecord,
                    serverVersion: r.serverVersion ?? res.serverTime,
                    localVersion: 1,
                    updatedAt: r.serverVersion ?? res.serverTime,
                    syncedAt: res.serverTime,
                    deleted: false,
                    syncState: 'synced',
                  },
                ]);
              }
              await deleteOutboxItem(op.clientOpId);
            } else if (r.status === 'conflict') {
              batchProgressed = true;
              const conflict: OfflineConflictRecord = {
                conflictId: `cnf_${op.clientOpId}`,
                companyId,
                userId: op.userId ?? userId ?? null,
                entityType: op.entityType,
                entityId: String(r.serverId ?? op.entityId ?? ''),
                clientOpId: op.clientOpId,
                localPayload: op.payload,
                serverPayload: r.serverRecord || {},
                conflictingFields: r.conflictingFields || [],
                baseVersion: op.baseVersion,
                serverVersion: r.serverVersion ?? null,
                reason: r.error || 'Record was modified on another device.',
                resolved: false,
                createdAt: new Date().toISOString(),
              };
              await putConflictRecord(conflict);
              await putOutboxItem({
                ...op,
                syncState: 'conflict',
                lastError: conflict.reason,
                conflictDetail: conflict as unknown as Record<string, unknown>,
                updatedAt: new Date().toISOString(),
              });
            } else {
              batchProgressed = true;
              const attempts = op.attempts + 1;
              const isPermanent = r.code === 'FORBIDDEN' || r.code === 'VALIDATION_ERROR' || r.code === 'UNSUPPORTED_SYNC_OP';
              const deadLetter = isPermanent || attempts >= MAX_SYNC_ATTEMPTS;
              const delay = computeRetryDelayMs(attempts);
              if (!deadLetter) {
                shouldScheduleRetry = true;
                maxBackoffMs = Math.max(maxBackoffMs, delay);
              }
              await putOutboxItem({
                ...op,
                syncState: deadLetter ? 'dead_letter' : 'failed',
                attempts,
                nextRetryAt: deadLetter ? null : Date.now() + delay,
                lastError: r.error || 'Rejected by server validation',
                updatedAt: new Date().toISOString(),
              });
            }
          }
        } catch (err: any) {
          const isAuthErr = err instanceof ApiError && (err.status === 401 || err.status === 403);
          const attemptsDelta = 1;
          for (const op of batch) {
            const attempts = op.attempts + attemptsDelta;
            const delay = computeRetryDelayMs(attempts);
            if (!isAuthErr && attempts < MAX_SYNC_ATTEMPTS) {
              shouldScheduleRetry = true;
              maxBackoffMs = Math.max(maxBackoffMs, delay);
            }
            await putOutboxItem({
              ...op,
              syncState: isAuthErr ? 'pending' : attempts >= MAX_SYNC_ATTEMPTS ? 'dead_letter' : 'failed',
              attempts,
              nextRetryAt: isAuthErr || attempts >= MAX_SYNC_ATTEMPTS ? null : Date.now() + delay,
              lastError: isAuthErr
                ? 'Sign in again to resume syncing'
                : err?.name === 'AbortError'
                ? 'Sync request timed out — will retry'
                : err?.message || 'Sync request interrupted',
              updatedAt: new Date().toISOString(),
            });
          }
          cycleError = isAuthErr
            ? 'Session expired. Sign in again to resume syncing.'
            : err?.message || 'Synchronization interrupted';
          if (isAuthErr) {
            authAborted = true;
          }
          break;
        } finally {
          if (timer) clearTimeout(timer);
        }

        if (!batchProgressed || eligible.length <= 50) break;
      }

      if (!authAborted) {
        // 2. Flush existing delivery field outbox
        const delRes = await flushDeliverySyncQueue(companyId).catch(() => null);
        if (delRes && (delRes.applied > 0 || delRes.replayed > 0)) {
          anyApplied = true;
        }

        // 3. Flush queued attachments scoped strictly to this user (resolving mapped parent IDs)
        const attRes = await flushQueuedAttachments(companyId, userId ?? null);
        if (attRes.uploaded > 0) anyApplied = true;
        if (attRes.authAborted) {
          authAborted = true;
          cycleError = 'Session expired. Sign in again to resume attachment uploads.';
        } else if (attRes.failed > 0) {
          shouldScheduleRetry = true;
          maxBackoffMs = Math.max(maxBackoffMs, attRes.retryDelayMs);
          if (!cycleError) cycleError = 'One or more queued attachments failed to upload.';
        }

        // 4. Incremental delta pull to refresh local IndexedDB cache
        if (!authAborted) {
          await hydrateTenantOfflineStore(companyId).catch(() => undefined);
        }
      }

      if (anyApplied) {
        emitAccountingUpdated();
      }
      lastError = cycleError;
    } finally {
      inFlightSync = null;
    }

    if (shouldScheduleRetry) {
      scheduleRetry(companyId, userId ?? null, maxBackoffMs);
    }
    return computeSyncStatus(companyId, { syncing: false, reachable: lastReachable });
  };

  // Cross-tab leader lock via Web Locks API so multiple open tabs on the same
  // browser never run duplicate overlapping sync cycles simultaneously.
  const navLocks =
    typeof navigator !== 'undefined' && 'locks' in navigator
      ? (navigator as unknown as {
          locks: {
            request<T>(
              name: string,
              opts: { ifAvailable?: boolean },
              cb: (lock: unknown) => Promise<T>
            ): Promise<T>;
          };
        }).locks
      : null;

  inFlightSync = navLocks
    ? navLocks
        .request(`prime-erp-offline-sync-c${companyId}`, { ifAvailable: true }, async lock => {
          if (!lock) {
            inFlightSync = null;
            return computeSyncStatus(companyId);
          }
          return runInner();
        })
        .catch(err => {
          inFlightSync = null;
          throw err;
        })
    : runInner();

  return inFlightSync;
}

// ─── Conflict Resolution & Retry Actions ─────────────────────────────────────

export async function resolveConflictKeepServer(
  companyId: number,
  conflictId: string,
  userId?: number | null
): Promise<void> {
  const all = await listConflicts(companyId, false, userId);
  const target = all.find(c => c.conflictId === conflictId);
  if (!target) return;

  await putConflictRecord({
    ...target,
    resolved: true,
    resolution: 'keep_server',
    resolvedAt: new Date().toISOString(),
  });
  await putOfflineRecords(companyId, target.entityType, [
    {
      recordId: target.entityId,
      serverId: target.entityId,
      data: target.serverPayload,
      serverVersion: target.serverVersion,
      updatedAt: target.serverVersion || new Date().toISOString(),
      syncedAt: new Date().toISOString(),
      deleted: false,
      syncState: 'synced',
    },
  ]);
  await deleteOutboxItem(target.clientOpId);
  await computeSyncStatus(companyId);
  emitAccountingUpdated();
}

export async function resolveConflictKeepLocal(
  companyId: number,
  conflictId: string,
  userId?: number | null
): Promise<void> {
  const all = await listConflicts(companyId, false, userId);
  const target = all.find(c => c.conflictId === conflictId);
  if (!target) return;

  await putConflictRecord({
    ...target,
    resolved: true,
    resolution: 'keep_local',
    resolvedAt: new Date().toISOString(),
  });
  await deleteOutboxItem(target.clientOpId);

  // Re-queue local edits using the latest serverVersion so optimistic concurrency succeeds cleanly.
  await queueOfflineUpdate({
    companyId,
    userId: userId ?? null,
    entityType: target.entityType as SyncEntityType,
    opType: `${target.entityType}.update`,
    entityId: Number.isNaN(Number(target.entityId)) ? target.entityId : Number(target.entityId),
    patch: target.localPayload,
    baseVersion: target.serverVersion,
    baseSnapshot: target.serverPayload,
  });
}

export async function retryFailedOutboxItem(
  companyId: number,
  clientOpId: string,
  userId?: number | null
): Promise<void> {
  const ops = await listOutboxItems(companyId);
  const target = ops.find(o => o.clientOpId === clientOpId);
  if (!target) return;
  await putOutboxItem({
    ...target,
    syncState: 'pending',
    attempts: 0,
    nextRetryAt: null,
    lastError: null,
    updatedAt: new Date().toISOString(),
  });
  await runFullSyncCycle(companyId, userId);
}

export async function dismissOutboxItem(companyId: number, clientOpId: string): Promise<void> {
  await deleteOutboxItem(clientOpId);
  await computeSyncStatus(companyId);
}
