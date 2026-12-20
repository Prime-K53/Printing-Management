/**
 * Offline-First Delivery Sync Engine (IndexedDB Outbox + POST /api/sync/ops).
 *
 * All delivery field actions (Dispatch, Failed Delivery Attempt, Transit GPS,
 * Proof of Delivery Confirmation, Reasoned Cancellation) are persisted locally
 * into IndexedDB FIRST and flushed idempotently through `/api/sync/ops`.
 * Never writes directly to Supabase from the client.
 */
import { ApiError } from './http';
import { DeliverySyncOpType, syncApi, SyncOpResult } from './v2Api';

const DB_NAME = 'prime_erp_delivery_offline';
const DB_VERSION = 1;
const STORE_OUTBOX = 'sync_outbox';
export const DELIVERY_SYNC_CHANGED_EVENT = 'pms:delivery-sync-changed';

export type OutboxSyncState = 'pending' | 'syncing' | 'failed';

export interface QueuedDeliveryOp {
  clientOpId: string;
  companyId: number;
  userId?: number | null;
  opType: DeliverySyncOpType;
  entityId: number;
  capturedAt: string;
  payload: Record<string, any>;
  syncState: OutboxSyncState;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EnqueueDeliverySyncOutcome {
  status: 'synced' | 'queued_offline';
  clientOpId: string;
  deliveryNote?: any;
  serverResult?: SyncOpResult;
}

export interface FlushSyncSummary {
  attempted: number;
  applied: number;
  replayed: number;
  rejected: number;
  remainingPending: number;
  results: SyncOpResult[];
  offlineAborted: boolean;
}

// Memory fallback strictly for headless Node environments without IndexedDB
const memoryFallbackStore = new Map<string, QueuedDeliveryOp>();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openOutboxDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        const store = db.createObjectStore(STORE_OUTBOX, { keyPath: 'clientOpId' });
        store.createIndex('by_company', 'companyId', { unique: false });
        store.createIndex('by_entity', 'entityId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open offline delivery database'));
  });
}

function notifySyncChanged(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(DELIVERY_SYNC_CHANGED_EVENT));
  }
}

export function generateClientOpId(prefix = 'dnop'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function idbPutOp(record: QueuedDeliveryOp): Promise<void> {
  if (!hasIndexedDb()) {
    memoryFallbackStore.set(record.clientOpId, { ...record });
    return;
  }
  const db = await openOutboxDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, 'readwrite');
      tx.objectStore(STORE_OUTBOX).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to write offline sync record'));
    });
  } finally {
    db.close();
  }
}

async function idbGetOp(clientOpId: string): Promise<QueuedDeliveryOp | null> {
  if (!hasIndexedDb()) {
    const rec = memoryFallbackStore.get(clientOpId);
    return rec ? { ...rec } : null;
  }
  const db = await openOutboxDb();
  try {
    return await new Promise<QueuedDeliveryOp | null>((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, 'readonly');
      const req = tx.objectStore(STORE_OUTBOX).get(clientOpId);
      req.onsuccess = () => resolve((req.result as QueuedDeliveryOp) || null);
      req.onerror = () => reject(req.error || new Error('Failed to read offline sync record'));
    });
  } finally {
    db.close();
  }
}

async function idbDeleteOp(clientOpId: string): Promise<void> {
  if (!hasIndexedDb()) {
    memoryFallbackStore.delete(clientOpId);
    return;
  }
  const db = await openOutboxDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, 'readwrite');
      tx.objectStore(STORE_OUTBOX).delete(clientOpId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to remove synced record'));
    });
  } finally {
    db.close();
  }
}

function matchesDeliveryOwner(itemUserId: number | null | undefined, filterUserId?: number | null): boolean {
  if (filterUserId == null) return true;
  if (itemUserId == null) return false;
  return Number(itemUserId) === Number(filterUserId);
}

export async function listDeliveryOutbox(
  companyId?: number,
  userId?: number | null
): Promise<QueuedDeliveryOp[]> {
  let all: QueuedDeliveryOp[];
  if (!hasIndexedDb()) {
    all = Array.from(memoryFallbackStore.values()).map(r => ({ ...r }));
  } else {
    const db = await openOutboxDb();
    try {
      all = await new Promise<QueuedDeliveryOp[]>((resolve, reject) => {
        const tx = db.transaction(STORE_OUTBOX, 'readonly');
        const store = tx.objectStore(STORE_OUTBOX);
        const req =
          companyId != null
            ? store.index('by_company').getAll(IDBKeyRange.only(companyId))
            : store.getAll();
        req.onsuccess = () => resolve((req.result as QueuedDeliveryOp[]) || []);
        req.onerror = () => reject(req.error || new Error('Failed to list offline delivery queue'));
      });
    } finally {
      db.close();
    }
  }
  return all
    .filter(
      item =>
        (companyId != null ? item.companyId === companyId : true) &&
        matchesDeliveryOwner(item.userId, userId)
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * Clears locally queued offline delivery payloads.
 * When `companyId` and/or `userId` are provided, only matching records are removed
 * so another user's or tenant's pending delivery work on a shared device is never lost.
 */
export async function clearDeliveryOutbox(options?: {
  companyId?: number;
  userId?: number | null;
}): Promise<void> {
  const cid = options?.companyId;
  const uid = options?.userId ?? null;
  const scoped = cid != null || uid != null;

  if (!scoped) {
    memoryFallbackStore.clear();
  } else {
    for (const [k, v] of memoryFallbackStore) {
      if ((cid == null || v.companyId === cid) && matchesDeliveryOwner(v.userId, uid)) {
        memoryFallbackStore.delete(k);
      }
    }
  }

  if (!hasIndexedDb()) {
    notifySyncChanged();
    return;
  }
  const db = await openOutboxDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, 'readwrite');
      const store = tx.objectStore(STORE_OUTBOX);
      if (!scoped) {
        store.clear();
      } else {
        const req =
          cid != null
            ? store.index('by_company').getAll(IDBKeyRange.only(cid))
            : store.getAll();
        req.onsuccess = () => {
          const rows = (req.result as QueuedDeliveryOp[]) || [];
          for (const row of rows) {
            if (matchesDeliveryOwner(row.userId, uid)) {
              store.delete(row.clientOpId);
            }
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to clear offline delivery queue'));
    });
  } finally {
    db.close();
  }
  notifySyncChanged();
}

export async function clearDeliveryOutboxForTesting(): Promise<void> {
  await clearDeliveryOutbox();
}

export async function enqueueDeliveryOp(input: {
  clientOpId?: string;
  companyId: number;
  userId?: number | null;
  opType: DeliverySyncOpType;
  entityId: number;
  capturedAt?: string;
  payload: Record<string, any>;
}): Promise<QueuedDeliveryOp> {
  const now = new Date().toISOString();
  const record: QueuedDeliveryOp = {
    clientOpId: input.clientOpId || generateClientOpId(),
    companyId: Number(input.companyId) || 0,
    userId: input.userId ?? null,
    opType: input.opType,
    entityId: Number(input.entityId),
    capturedAt: input.capturedAt || now,
    payload: input.payload || {},
    syncState: 'pending',
    attempts: 0,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  };
  await idbPutOp(record);
  notifySyncChanged();
  return record;
}

export async function dismissFailedSyncOp(clientOpId: string): Promise<void> {
  await idbDeleteOp(clientOpId);
  notifySyncChanged();
}

export async function retryFailedSyncOps(companyId?: number): Promise<FlushSyncSummary> {
  const ops = await listDeliveryOutbox(companyId);
  for (const op of ops) {
    if (op.syncState === 'failed') {
      await idbPutOp({
        ...op,
        syncState: 'pending',
        lastError: null,
        updatedAt: new Date().toISOString(),
      });
    }
  }
  notifySyncChanged();
  return flushDeliverySyncQueue(companyId);
}

let inFlightFlush: Promise<FlushSyncSummary> | null = null;

function isNavigatorOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export async function flushDeliverySyncQueue(companyId?: number): Promise<FlushSyncSummary> {
  if (inFlightFlush) {
    return inFlightFlush;
  }

  inFlightFlush = (async (): Promise<FlushSyncSummary> => {
    const queue = await listDeliveryOutbox(companyId);
    const pendingOps = queue.filter(op => op.syncState === 'pending' || op.syncState === 'syncing');

    if (pendingOps.length === 0) {
      return {
        attempted: 0,
        applied: 0,
        replayed: 0,
        rejected: 0,
        remainingPending: 0,
        results: [],
        offlineAborted: false,
      };
    }

    if (isNavigatorOffline()) {
      return {
        attempted: 0,
        applied: 0,
        replayed: 0,
        rejected: 0,
        remainingPending: pendingOps.length,
        results: [],
        offlineAborted: true,
      };
    }

    let applied = 0;
    let replayed = 0;
    let rejected = 0;
    const allResults: SyncOpResult[] = [];
    let offlineAborted = false;

    for (let i = 0; i < pendingOps.length; i += 50) {
      const batch = pendingOps.slice(i, i + 50);
      for (const op of batch) {
        await idbPutOp({
          ...op,
          syncState: 'syncing',
          attempts: op.attempts + 1,
          updatedAt: new Date().toISOString(),
        });
      }

      try {
        const res = await syncApi.pushOps(
          batch.map(op => ({
            clientOpId: op.clientOpId,
            opType: op.opType,
            entityId: op.entityId,
            capturedAt: op.capturedAt,
            payload: op.payload,
          }))
        );

        const resultMap = new Map<string, SyncOpResult>();
        for (const r of res.results || []) {
          resultMap.set(r.clientOpId, r);
          allResults.push(r);
        }

        for (const op of batch) {
          const r = resultMap.get(op.clientOpId);
          if (!r) {
            await idbPutOp({
              ...op,
              syncState: 'pending',
              updatedAt: new Date().toISOString(),
            });
            continue;
          }
          if (r.status === 'applied') {
            applied += 1;
            await idbDeleteOp(op.clientOpId);
          } else if (r.status === 'duplicate_replayed') {
            replayed += 1;
            await idbDeleteOp(op.clientOpId);
          } else {
            rejected += 1;
            await idbPutOp({
              ...op,
              syncState: 'failed',
              lastError: r.error || 'Rejected by server validation',
              updatedAt: new Date().toISOString(),
            });
          }
        }
      } catch (err: any) {
        const isTransient =
          (err instanceof ApiError && (err.isOffline || err.status >= 500 || err.status === 0)) ||
          isNavigatorOffline();
        for (const op of batch) {
          await idbPutOp({
            ...op,
            syncState: isTransient ? 'pending' : 'failed',
            lastError: isTransient ? null : err?.message || 'Sync failed',
            updatedAt: new Date().toISOString(),
          });
        }
        if (isTransient) {
          offlineAborted = true;
          break;
        }
        throw err;
      }
    }

    notifySyncChanged();
    const after = await listDeliveryOutbox(companyId);
    return {
      attempted: pendingOps.length,
      applied,
      replayed,
      rejected,
      remainingPending: after.filter(op => op.syncState === 'pending').length,
      results: allResults,
      offlineAborted,
    };
  })();

  try {
    return await inFlightFlush;
  } finally {
    inFlightFlush = null;
  }
}

/**
 * Local-first write path:
 * 1) Persists the delivery action into IndexedDB first.
 * 2) If offline, immediately returns `{ status: 'queued_offline', clientOpId }`.
 * 3) If online, flushes via `/api/sync/ops`:
 *    - If server accepts (`applied` / `duplicate_replayed`), returns `{ status: 'synced', deliveryNote }`.
 *    - If network drops mid-request, preserves the queued op in IndexedDB as `pending` and returns `queued_offline`.
 *    - If server deterministically rejects validation/RBAC (e.g. blank signature, unauthorized override),
 *      cleans up the rejected outbox item and throws so the driver can correct it immediately.
 */
export async function enqueueAndTrySyncDeliveryOp(input: {
  clientOpId?: string;
  companyId: number;
  userId?: number | null;
  opType: DeliverySyncOpType;
  entityId: number;
  capturedAt?: string;
  payload: Record<string, any>;
}): Promise<EnqueueDeliverySyncOutcome> {
  const queued = await enqueueDeliveryOp(input);

  if (isNavigatorOffline()) {
    return { status: 'queued_offline', clientOpId: queued.clientOpId };
  }

  let summary: FlushSyncSummary;
  try {
    summary = await flushDeliverySyncQueue(input.companyId);
  } catch (err) {
    // Only transport/offline errors remain queued; other errors already marked/surfaced
    if (err instanceof ApiError && err.isOffline) {
      return { status: 'queued_offline', clientOpId: queued.clientOpId };
    }
    throw err;
  }

  const ownResult = summary.results.find(r => r.clientOpId === queued.clientOpId);
  if (ownResult) {
    if (ownResult.status === 'rejected') {
      await idbDeleteOp(queued.clientOpId);
      notifySyncChanged();
      throw new ApiError(ownResult.error || 'Operation rejected by server', 422, ownResult, ownResult.code);
    }
    return {
      status: 'synced',
      clientOpId: queued.clientOpId,
      deliveryNote: ownResult.deliveryNote,
      serverResult: ownResult,
    };
  }

  const stillQueued = await idbGetOp(queued.clientOpId);
  if (!stillQueued) {
    return { status: 'synced', clientOpId: queued.clientOpId };
  }
  return { status: 'queued_offline', clientOpId: queued.clientOpId };
}

/**
 * Merge locally queued IndexedDB mutations cleanly onto server-loaded delivery notes
 * so drivers see accurate optimistic state with an explicit "Pending Offline Sync" badge.
 */
export function applyLocalDeliveryOverlays<T extends Record<string, any>>(
  notes: T[],
  outboxOps: QueuedDeliveryOp[]
): Array<T & { localPendingSync?: boolean; pendingOpTypes?: string[] }> {
  const opsByNote = new Map<number, QueuedDeliveryOp[]>();
  for (const op of outboxOps) {
    if (op.syncState === 'failed') continue;
    const list = opsByNote.get(op.entityId) || [];
    list.push(op);
    opsByNote.set(op.entityId, list);
  }

  return notes.map(note => {
    const ops = opsByNote.get(Number(note.id));
    if (!ops || ops.length === 0) return note;

    let merged: any = {
      ...note,
      localPendingSync: true,
      syncStatus: 'pending_offline_sync',
      pendingOpTypes: ops.map(o => o.opType),
    };

    for (const op of ops) {
      const p = op.payload || {};
      if (op.opType === 'delivery.assign') {
        if (p.assignedDriverId != null) merged.assignedDriverId = p.assignedDriverId;
        if (p.driverName) merged.driverName = p.driverName;
        if (p.assignedVehicleId != null) merged.assignedVehicleId = p.assignedVehicleId;
        if (p.vehicleReg) merged.vehicleReg = p.vehicleReg;
      } else if (op.opType === 'delivery.dispatch') {
        merged.status = 'in_transit';
        merged.dispatchedAt = p.dispatchedAt || op.capturedAt;
        if (p.driverName) merged.driverName = p.driverName;
        if (p.vehicleReg) merged.vehicleReg = p.vehicleReg;
      } else if (op.opType === 'delivery.record_attempt') {
        merged.attemptCount = Number(merged.attemptCount || 0) + 1;
      } else if (op.opType === 'delivery.confirm_pod') {
        merged.status = 'delivered';
        merged.recipientName = p.recipientName || merged.recipientName;
        merged.deliveredAt = p.deliveredAt || op.capturedAt;
        merged.podSummary = {
          proofId: 0,
          recipientName: p.recipientName,
          confirmationMode: p.gpsException ? 'gps_exception' : 'standard',
          gpsLatitude: p.gps?.latitude ?? null,
          gpsLongitude: p.gps?.longitude ?? null,
          gpsAccuracyMeters: p.gps?.accuracyMeters ?? null,
          gpsCapturedAt: p.gps?.capturedAt || op.capturedAt,
          deliveredAt: p.deliveredAt || op.capturedAt,
          serverVerifiedAt: '',
          hasSignature: Boolean(p.signatureDataUrl),
          hasPhoto: Boolean(p.photoDataUrl),
          exceptionReason: p.exceptionReason || null,
        };
      } else if (op.opType === 'delivery.cancel') {
        merged.status = 'cancelled';
        merged.cancellationReason = p.reason || merged.cancellationReason;
        merged.cancelledAt = op.capturedAt;
      }
    }

    return merged;
  });
}

export function applyWorkspaceOfflineOverlay(workspace: any, outboxOps: QueuedDeliveryOp[]): any {
  if (!workspace?.deliveryNote) return workspace;
  const noteId = Number(workspace.deliveryNote.id);
  const ops = outboxOps.filter(o => Number(o.entityId) === noteId && o.syncState !== 'failed');
  if (ops.length === 0) return workspace;

  const cloned = {
    ...workspace,
    deliveryNote: { ...workspace.deliveryNote, syncStatus: 'pending_offline_sync', localPendingSync: true },
    attempts: [...(workspace.attempts || [])],
    statusHistory: [...(workspace.statusHistory || [])],
    gpsLogs: [...(workspace.gpsLogs || [])],
    permissions: { ...(workspace.permissions || {}) },
  };

  for (const op of ops) {
    const p = op.payload || {};
    if (op.opType === 'delivery.dispatch') {
      cloned.deliveryNote.status = 'in_transit';
      cloned.deliveryNote.dispatchedAt = p.dispatchedAt || op.capturedAt;
      if (p.driverName) cloned.deliveryNote.driverName = p.driverName;
      if (p.vehicleReg) cloned.deliveryNote.vehicleReg = p.vehicleReg;
      cloned.permissions.canDispatch = false;
      cloned.permissions.canDeliver = true;
      cloned.permissions.canRecordAttempt = true;
    } else if (op.opType === 'delivery.record_attempt') {
      cloned.attempts.unshift({
        id: -Date.now(),
        attemptNumber: cloned.attempts.length + 1,
        attemptedAt: p.attemptedAt || op.capturedAt,
        outcome: p.outcome || 'failed',
        reason: p.reason,
        notes: p.notes || null,
        driverName: cloned.deliveryNote.driverName || null,
        gpsLatitude: p.gps?.latitude ?? null,
        gpsLongitude: p.gps?.longitude ?? null,
        gpsAccuracyMeters: p.gps?.accuracyMeters ?? null,
        recordedByUsername: 'Pending offline sync',
      });
    } else if (op.opType === 'delivery.confirm_pod') {
      cloned.deliveryNote.status = 'delivered';
      cloned.deliveryNote.recipientName = p.recipientName;
      cloned.deliveryNote.deliveredAt = p.deliveredAt || op.capturedAt;
      cloned.deliveryNote.immutable = true;
      cloned.permissions.canDispatch = false;
      cloned.permissions.canDeliver = false;
      cloned.permissions.canRecordAttempt = false;
      cloned.permissions.canCancel = false;
      cloned.proof = {
        id: 0,
        deliveryNoteId: noteId,
        recipientName: p.recipientName,
        signatureDataUrl: p.signatureDataUrl,
        photoDataUrl: p.photoDataUrl || null,
        remarks: p.remarks || p.notes || null,
        gpsLatitude: p.gps?.latitude ?? null,
        gpsLongitude: p.gps?.longitude ?? null,
        gpsAccuracyMeters: p.gps?.accuracyMeters ?? null,
        gpsCapturedAt: p.gps?.capturedAt || op.capturedAt,
        dispatchGpsLatitude: null,
        dispatchGpsLongitude: null,
        dispatchGpsAccuracyMeters: null,
        deviceInfo: p.deviceInfo || null,
        deliveredAt: p.deliveredAt || op.capturedAt,
        driverId: cloned.deliveryNote.assignedDriverId || null,
        driverName: cloned.deliveryNote.driverName || null,
        vehicleReg: cloned.deliveryNote.vehicleReg || null,
        confirmedByUserId: null,
        confirmedByUsername: 'Queued offline',
        confirmationMode: p.gpsException ? 'gps_exception' : 'standard',
        exceptionReason: p.exceptionReason || null,
        clientOpId: op.clientOpId,
        serverVerifiedAt: '',
      };
    } else if (op.opType === 'delivery.cancel') {
      cloned.deliveryNote.status = 'cancelled';
      cloned.deliveryNote.cancellationReason = p.reason;
      cloned.deliveryNote.cancelledAt = op.capturedAt;
      cloned.permissions.canDispatch = false;
      cloned.permissions.canDeliver = false;
      cloned.permissions.canRecordAttempt = false;
      cloned.permissions.canCancel = false;
    }
  }

  return cloned;
}
