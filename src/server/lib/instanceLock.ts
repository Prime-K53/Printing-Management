import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const INSTANCE_LOCK_FILE = '.pms-instance.lock';
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_STALE_LOCK_MS = 90_000;

export interface InstanceLockMetadata {
  instanceId: string;
  pid: number;
  hostname: string;
  startedAt: string;
  heartbeatAt: string;
}

export type InstanceLockRejectionReason =
  | 'same_host_active'
  | 'foreign_host_active'
  | 'foreign_host_stale'
  | 'corrupt_metadata'
  | 'contention';

export class DatabaseInstanceLockedError extends Error {
  readonly code = 'DB_INSTANCE_LOCKED';
  readonly reason: InstanceLockRejectionReason;
  readonly lockPath: string;
  readonly holder: InstanceLockMetadata | null;

  constructor(
    message: string,
    lockPath: string,
    holder: InstanceLockMetadata | null,
    reason: InstanceLockRejectionReason = 'contention'
  ) {
    super(message);
    this.name = 'DatabaseInstanceLockedError';
    this.lockPath = lockPath;
    this.holder = holder;
    this.reason = reason;
  }
}

export interface InstanceLockHealthStatus {
  active: boolean;
  lockPath: string | null;
  instanceId: string | null;
  pid: number | null;
  hostname: string | null;
  heartbeatHealthy: boolean;
  lastHeartbeatAt: string | null;
  lastHeartbeatError: string | null;
  consecutiveHeartbeatFailures: number;
  ownershipLost: boolean;
}

export interface AcquiredInstanceLock {
  lockPath: string;
  metadata: InstanceLockMetadata;
  getStatus(): InstanceLockHealthStatus;
  /** Test/diagnostic helper to force an immediate heartbeat cycle. */
  tickHeartbeat(): void;
  release(): void;
}

const activeLocksByDir = new Map<string, AcquiredInstanceLock>();

export function getActiveInstanceLockStatus(dbDataDir?: string): InstanceLockHealthStatus {
  if (dbDataDir) {
    const found = activeLocksByDir.get(path.resolve(dbDataDir));
    if (found) return found.getStatus();
  } else if (activeLocksByDir.size > 0) {
    const first = activeLocksByDir.values().next().value as AcquiredInstanceLock;
    return first.getStatus();
  }
  return {
    active: false,
    lockPath: dbDataDir ? path.join(path.resolve(dbDataDir), INSTANCE_LOCK_FILE) : null,
    instanceId: null,
    pid: null,
    hostname: null,
    heartbeatHealthy: true,
    lastHeartbeatAt: null,
    lastHeartbeatError: null,
    consecutiveHeartbeatFailures: 0,
    ownershipLost: false,
  };
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    // EPERM means the process exists but belongs to another user — treat as active.
    if (err?.code === 'EPERM') return true;
    return false;
  }
}

function readLockFile(lockPath: string): { raw: string; parsed: InstanceLockMetadata | null; mtimeMs: number } | null {
  try {
    const stat = fs.statSync(lockPath);
    const raw = fs.readFileSync(lockPath, 'utf8');
    let parsed: InstanceLockMetadata | null = null;
    try {
      const obj = JSON.parse(raw);
      if (
        obj &&
        typeof obj === 'object' &&
        typeof obj.instanceId === 'string' &&
        obj.instanceId.length > 0 &&
        typeof obj.pid === 'number' &&
        Number.isInteger(obj.pid) &&
        obj.pid > 0 &&
        typeof obj.hostname === 'string' &&
        obj.hostname.length > 0 &&
        typeof obj.heartbeatAt === 'string'
      ) {
        parsed = obj as InstanceLockMetadata;
      }
    } catch {
      parsed = null;
    }
    return { raw, parsed, mtimeMs: stat.mtimeMs };
  } catch {
    return null;
  }
}

function writeLockMetadataAtomic(lockPath: string, metadata: InstanceLockMetadata): void {
  const tmpPath = `${lockPath}.tmp.${metadata.instanceId}.${crypto.randomBytes(3).toString('hex')}`;
  const payload = JSON.stringify(metadata, null, 2);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
    fs.writeFileSync(fd, payload, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    try { fs.chmodSync(tmpPath, 0o600); } catch {}
    fs.renameSync(tmpPath, lockPath);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

/**
 * Acquires a process-safe exclusive ownership lock for an embedded PGlite data directory.
 *
 * Safety invariants:
 * - O_CREAT | O_EXCL creation with fsync'd metadata (instanceId, pid, hostname, heartbeatAt).
 * - Same-host live PID is ALWAYS treated as active.
 * - Same-host dead PID is reclaimed safely via atomic rename-then-create.
 * - Foreign-host locks NEVER auto-steal (even with an expired heartbeat) because a remote
 *   PID cannot be proven dead from this host — fails closed with operator runbook guidance.
 * - Corrupt/unreadable lock metadata fails closed (never silently overridden).
 * - Release only deletes the lock file if its instanceId matches the caller's token.
 */
export function acquireDatabaseInstanceLock(
  dbDataDir: string,
  options?: {
    heartbeatIntervalMs?: number;
    staleLockMs?: number;
  }
): AcquiredInstanceLock {
  const resolvedDir = path.resolve(dbDataDir);
  fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(resolvedDir, 0o700); } catch {}

  const lockPath = path.join(resolvedDir, INSTANCE_LOCK_FILE);
  const heartbeatIntervalMs = options?.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const staleLockMs = options?.staleLockMs ?? DEFAULT_STALE_LOCK_MS;
  const currentHost = os.hostname();
  const nowIso = new Date().toISOString();
  const metadata: InstanceLockMetadata = {
    instanceId: crypto.randomUUID(),
    pid: process.pid,
    hostname: currentHost,
    startedAt: nowIso,
    heartbeatAt: nowIso,
  };

  const tryCreateExclusive = (): boolean => {
    let fd: number | null = null;
    try {
      fd = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_RDWR, 0o600);
      fs.writeFileSync(fd, JSON.stringify(metadata, null, 2), 'utf8');
      fs.fsyncSync(fd);
      return true;
    } catch (err: any) {
      if (err?.code === 'EEXIST') return false;
      throw err;
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
      }
    }
  };

  let acquired = tryCreateExclusive();
  if (!acquired) {
    const existing = readLockFile(lockPath);
    if (!existing) {
      acquired = tryCreateExclusive();
    } else {
      const nowMs = Date.now();
      const holder = existing.parsed;
      const heartbeatMs = holder ? Date.parse(holder.heartbeatAt) : NaN;
      const lastSeenMs = Number.isFinite(heartbeatMs) ? heartbeatMs : existing.mtimeMs;
      const ageMs = nowMs - lastSeenMs;

      if (!holder) {
        // Corrupt or partially written metadata: fail closed because host/PID ownership cannot be proven safe.
        throw new DatabaseInstanceLockedError(
          `Database directory "${resolvedDir}" has an unreadable or corrupted lock file ("${INSTANCE_LOCK_FILE}", age=${Math.max(0, Math.round(ageMs / 1000))}s). Refusing to start automatically. Follow docs/runbooks/incident-response.md (Playbook 7) after confirming no process holds this volume.`,
          lockPath,
          null,
          'corrupt_metadata'
        );
      }

      const sameHost = holder.hostname === currentHost;
      if (sameHost && isPidAlive(holder.pid)) {
        throw new DatabaseInstanceLockedError(
          `Database directory "${resolvedDir}" is already locked by active process pid=${holder.pid} on ${holder.hostname} (instanceId=${holder.instanceId}). Refuse to start a second instance.`,
          lockPath,
          holder,
          'same_host_active'
        );
      }

      if (!sameHost) {
        const isStale = ageMs >= staleLockMs;
        throw new DatabaseInstanceLockedError(
          `Database directory "${resolvedDir}" is locked by foreign host ${holder.hostname} pid=${holder.pid} (heartbeat ${Math.max(0, Math.round(ageMs / 1000))}s ago${isStale ? ', expired' : ''}). Foreign-host locks are never automatically stolen because remote PID death cannot be verified. Follow docs/runbooks/incident-response.md (Playbook 7).`,
          lockPath,
          holder,
          isStale ? 'foreign_host_stale' : 'foreign_host_active'
        );
      }

      // Same host and confirmed dead PID -> reclaim safely via atomic rename-then-create.
      const recheck = readLockFile(lockPath);
      if (recheck && recheck.raw === existing.raw) {
        const staleCopy = `${lockPath}.stale.${crypto.randomBytes(6).toString('hex')}`;
        try {
          fs.renameSync(lockPath, staleCopy);
          try { fs.unlinkSync(staleCopy); } catch {}
        } catch {
          // Another process raced us; tryCreateExclusive below decides winner.
        }
      }

      acquired = tryCreateExclusive();
      if (!acquired) {
        const winner = readLockFile(lockPath)?.parsed ?? null;
        throw new DatabaseInstanceLockedError(
          `Database directory "${resolvedDir}" lock contention detected; another process acquired ownership${winner ? ` (pid=${winner.pid}, host=${winner.hostname})` : ''}.`,
          lockPath,
          winner,
          'contention'
        );
      }
    }
  }

  let released = false;
  let heartbeatHealthy = true;
  let lastHeartbeatAt: string | null = nowIso;
  let lastHeartbeatError: string | null = null;
  let consecutiveHeartbeatFailures = 0;
  let ownershipLost = false;

  const tickHeartbeat = () => {
    if (released) return;
    try {
      const current = readLockFile(lockPath)?.parsed;
      if (!current || current.instanceId !== metadata.instanceId) {
        ownershipLost = true;
        heartbeatHealthy = false;
        consecutiveHeartbeatFailures += 1;
        lastHeartbeatError = current
          ? `Lock ownership lost to instanceId=${current.instanceId} (pid=${current.pid}, host=${current.hostname})`
          : 'Lock file disappeared or became unreadable while database is active';
        console.error('[instanceLock]', lastHeartbeatError);
        return;
      }
      metadata.heartbeatAt = new Date().toISOString();
      writeLockMetadataAtomic(lockPath, metadata);
      lastHeartbeatAt = metadata.heartbeatAt;
      heartbeatHealthy = true;
      lastHeartbeatError = null;
      consecutiveHeartbeatFailures = 0;
    } catch (err: any) {
      heartbeatHealthy = false;
      consecutiveHeartbeatFailures += 1;
      lastHeartbeatError = String(err?.message || err).slice(0, 240);
      console.error('[instanceLock] heartbeat update failed:', lastHeartbeatError);
    }
  };

  const heartbeatTimer = setInterval(tickHeartbeat, Math.max(1_000, heartbeatIntervalMs));
  heartbeatTimer.unref?.();

  const getStatus = (): InstanceLockHealthStatus => ({
    active: !released,
    lockPath,
    instanceId: metadata.instanceId,
    pid: metadata.pid,
    hostname: metadata.hostname,
    heartbeatHealthy,
    lastHeartbeatAt,
    lastHeartbeatError,
    consecutiveHeartbeatFailures,
    ownershipLost,
  });

  const release = () => {
    if (released) return;
    released = true;
    clearInterval(heartbeatTimer);
    if (activeLocksByDir.get(resolvedDir) === handle) {
      activeLocksByDir.delete(resolvedDir);
    }
    try {
      const current = readLockFile(lockPath)?.parsed;
      if (current && current.instanceId === metadata.instanceId) {
        fs.unlinkSync(lockPath);
      }
    } catch {
      // Already removed or inaccessible during forced shutdown.
    }
  };

  const handle: AcquiredInstanceLock = { lockPath, metadata, getStatus, tickHeartbeat, release };
  activeLocksByDir.set(resolvedDir, handle);
  return handle;
}
