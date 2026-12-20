/**
 * Pure, testable offline-first synchronization helpers:
 * - Dependency-ordered sorting for queued mutations
 * - Exponential backoff with jitter
 * - Optimistic concurrency comparison & safe field-level three-way merging
 * - Deterministic local-to-server ID rewriting inside nested payloads
 */

export type SyncEntityType =
  | 'customer'
  | 'customer_contact'
  | 'vendor'
  | 'inventory_item'
  | 'invoice'
  | 'bill'
  | 'employee'
  | 'delivery_note'
  | 'account'
  | 'printing_contract'
  | 'exam_paper'
  | 'settings';

export type OfflineRecordSyncState =
  | 'synced'
  | 'pending_create'
  | 'pending_update'
  | 'pending_delete'
  | 'conflict';

export type OfflineOutboxState =
  | 'pending'
  | 'syncing'
  | 'failed'
  | 'conflict'
  | 'dead_letter';

export interface OfflineOutboxItem {
  clientOpId: string;
  companyId: number;
  userId: number | null;
  entityType: SyncEntityType | string;
  opType: string;
  localId: string | null;
  entityId: number | string | null;
  dependsOnClientOpId: string | null;
  baseVersion: string | null;
  baseSnapshot?: Record<string, unknown> | null;
  capturedAt: string;
  payload: Record<string, unknown>;
  syncState: OfflineOutboxState;
  attempts: number;
  nextRetryAt: number | null;
  lastError: string | null;
  conflictDetail?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export const MAX_SYNC_ATTEMPTS = 5;

export function makeOfflineRecordKey(
  companyId: number,
  entityType: string,
  recordId: string | number
): string {
  return `c${Number(companyId)}:${entityType}:${String(recordId)}`;
}

export function makeOfflineIdMapKey(
  companyId: number,
  entityType: string,
  localId: string
): string {
  return `c${Number(companyId)}:${entityType}:${localId}`;
}

export function makeTempLocalId(prefix = 'local'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function isTempLocalId(id: string | number | null | undefined): boolean {
  if (typeof id !== 'string') return false;
  return id.startsWith('local_') || id.startsWith('tmp_');
}

/**
 * Computes exponential backoff with jitter so reconnecting clients in a
 * low-connectivity branch do not hammer the server simultaneously.
 */
export function computeRetryDelayMs(
  attempts: number,
  baseMs = 1500,
  maxMs = 60_000,
  randomFn: () => number = Math.random
): number {
  const safeAttempts = Math.max(1, Math.floor(attempts));
  const exp = Math.min(maxMs, baseMs * Math.pow(2, safeAttempts - 1));
  const jitter = Math.floor(randomFn() * Math.min(1000, exp * 0.35));
  return Math.min(maxMs, exp + jitter);
}

/**
 * Orders queued operations so:
 * 1) Explicit `dependsOnClientOpId` parents always precede children
 * 2) Creates precede updates, which precede deletes (for the same entity)
 * 3) Earlier `createdAt` items run first when independent
 */
export function orderOutboxOperations(ops: OfflineOutboxItem[]): OfflineOutboxItem[] {
  const byId = new Map<string, OfflineOutboxItem>();
  for (const op of ops) byId.set(op.clientOpId, op);

  const opPriority = (opType: string): number => {
    if (opType.endsWith('.create')) return 0;
    if (opType.endsWith('.update') || opType.endsWith('.assign') || opType.endsWith('.dispatch')) return 1;
    if (opType.endsWith('.record_attempt') || opType.endsWith('.transit_gps') || opType.endsWith('.confirm_pod')) return 2;
    if (opType.endsWith('.delete') || opType.endsWith('.cancel')) return 3;
    return 1;
  };

  const sortedSeed = [...ops].sort((a, b) => {
    const t = a.createdAt.localeCompare(b.createdAt);
    if (t !== 0) return t;
    return opPriority(a.opType) - opPriority(b.opType);
  });

  const ordered: OfflineOutboxItem[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();

  const visit = (op: OfflineOutboxItem): void => {
    if (visited.has(op.clientOpId) || visiting.has(op.clientOpId)) return;
    visiting.add(op.clientOpId);
    if (op.dependsOnClientOpId) {
      const parent = byId.get(op.dependsOnClientOpId);
      if (parent) visit(parent);
    }
    visiting.delete(op.clientOpId);
    visited.add(op.clientOpId);
    ordered.push(op);
  };

  for (const op of sortedSeed) visit(op);
  return ordered;
}

/**
 * Rewrites temporary client IDs (e.g. `local_abc...`) inside a child mutation's
 * payload once the parent record receives its authoritative server ID.
 */
export function applyIdMapToPayload(
  payload: Record<string, unknown>,
  idMap: Map<string, number>
): Record<string, unknown> {
  if (idMap.size === 0) return payload;
  const replaceValue = (val: unknown): unknown => {
    if (typeof val === 'string' && idMap.has(val)) {
      return idMap.get(val);
    }
    if (Array.isArray(val)) {
      return val.map(replaceValue);
    }
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        out[k] = replaceValue(v);
      }
      return out;
    }
    return val;
  };
  return replaceValue(payload) as Record<string, unknown>;
}

export interface MergeResult {
  kind: 'clean' | 'merged' | 'conflict';
  mergedPayload: Record<string, unknown>;
  conflictingFields: string[];
  autoMergedFields: string[];
}

const IGNORED_CONFLICT_FIELDS = new Set([
  'id',
  'companyId',
  'company_id',
  'createdAt',
  'created_at',
  'updatedAt',
  'updated_at',
  'syncVersion',
  'version',
]);

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined || a === '') && (b === null || b === undefined || b === '')) {
    return true;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Three-way field-level merge for optimistic concurrency control.
 * - If the server record has not changed since `baseVersion`, applies cleanly.
 * - If both sides changed *different* fields, merges automatically without data loss.
 * - If both sides changed the *same* field to different values, flags a conflict
 *   for user review instead of silently overwriting newer server data.
 */
export function mergeRecordChanges(params: {
  baseSnapshot: Record<string, unknown> | null | undefined;
  localPatch: Record<string, unknown>;
  serverRecord: Record<string, unknown>;
  baseVersion: string | null | undefined;
  serverVersion: string | null | undefined;
}): MergeResult {
  const { baseSnapshot, localPatch, serverRecord, baseVersion, serverVersion } = params;

  const sameVersion =
    !baseVersion || !serverVersion || String(baseVersion) === String(serverVersion);

  if (sameVersion) {
    return {
      kind: 'clean',
      mergedPayload: { ...localPatch },
      conflictingFields: [],
      autoMergedFields: [],
    };
  }

  // Server changed since the client last synced; attempt safe field-level merge
  // only when we have a base snapshot to compare against.
  if (!baseSnapshot) {
    const conflicting = Object.keys(localPatch).filter(
      k => !IGNORED_CONFLICT_FIELDS.has(k) && !valuesEqual(localPatch[k], serverRecord[k])
    );
    if (conflicting.length === 0) {
      return {
        kind: 'merged',
        mergedPayload: {},
        conflictingFields: [],
        autoMergedFields: [],
      };
    }
    return {
      kind: 'conflict',
      mergedPayload: { ...localPatch },
      conflictingFields: conflicting,
      autoMergedFields: [],
    };
  }

  const conflictingFields: string[] = [];
  const autoMergedFields: string[] = [];
  const mergedPayload: Record<string, unknown> = {};

  for (const [key, localValue] of Object.entries(localPatch)) {
    if (IGNORED_CONFLICT_FIELDS.has(key)) continue;
    const baseValue = baseSnapshot[key];
    const serverValue = serverRecord[key];

    const clientChanged = !valuesEqual(localValue, baseValue);
    const serverChanged = !valuesEqual(serverValue, baseValue);

    if (!clientChanged) {
      // Client didn't actually touch this field — keep server's newer value.
      continue;
    }
    if (!serverChanged) {
      // Only client touched this field — safe to apply on top of newer server record.
      mergedPayload[key] = localValue;
      autoMergedFields.push(key);
      continue;
    }
    if (valuesEqual(localValue, serverValue)) {
      // Both sides converged on the exact same value.
      continue;
    }
    conflictingFields.push(key);
  }

  if (conflictingFields.length > 0) {
    return {
      kind: 'conflict',
      mergedPayload,
      conflictingFields,
      autoMergedFields,
    };
  }

  return {
    kind: 'merged',
    mergedPayload,
    conflictingFields: [],
    autoMergedFields,
  };
}
