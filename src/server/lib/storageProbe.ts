import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type StorageDurabilityClass =
  | 'verified_persistent_mount'
  | 'unverified_mount'
  | 'ephemeral'
  | 'read_only'
  | 'missing';

export interface MountEntry {
  device: string;
  mountPoint: string;
  fsType: string;
  options: string[];
}

export interface DirectoryDurabilityReport {
  label: string;
  path: string;
  exists: boolean;
  writable: boolean;
  readOnly: boolean;
  fsType: string | null;
  mountPoint: string | null;
  mountInfoAvailable: boolean;
  isEphemeralPath: boolean;
  durability: StorageDurabilityClass;
  detail: string;
}

export interface SystemStorageDurabilityReport {
  mountInfoAvailable: boolean;
  database: DirectoryDurabilityReport | null;
  attachments: DirectoryDurabilityReport;
  localBackups: DirectoryDurabilityReport;
  remoteBackup: DirectoryDurabilityReport | null;
  overallStatus: 'ok' | 'warning' | 'error';
  summary: string;
}

const EPHEMERAL_FS_TYPES = new Set([
  'tmpfs',
  'ramfs',
  'devtmpfs',
  'overlay',
  'aufs',
  'squashfs',
  'proc',
  'sysfs',
]);

const PERSISTENT_BLOCK_OR_NET_FS_TYPES = new Set([
  'ext2',
  'ext3',
  'ext4',
  'xfs',
  'btrfs',
  'zfs',
  'f2fs',
  'jfs',
  'reiserfs',
  'nfs',
  'nfs4',
  'cifs',
  'smb3',
  'glusterfs',
  'ceph',
  'fuse.sshfs',
  'virtiofs',
]);

function unescapeMountPath(raw: string): string {
  return raw
    .replace(/\\040/g, ' ')
    .replace(/\\011/g, '\t')
    .replace(/\\012/g, '\n')
    .replace(/\\134/g, '\\');
}

export function readLinuxMounts(procMountsPath = '/proc/mounts'): MountEntry[] | null {
  try {
    if (!fs.existsSync(procMountsPath)) return null;
    const raw = fs.readFileSync(procMountsPath, 'utf8');
    const entries: MountEntry[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\s+/);
      if (parts.length < 4) continue;
      entries.push({
        device: parts[0],
        mountPoint: unescapeMountPath(parts[1]),
        fsType: parts[2].toLowerCase(),
        options: parts[3].split(','),
      });
    }
    return entries;
  } catch {
    return null;
  }
}

function findMountForPath(targetPath: string, mounts: MountEntry[]): MountEntry | null {
  let probe = path.resolve(targetPath);
  // Resolve deepest existing ancestor via realpathSync so symlinked paths map to true mountpoints.
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  try {
    probe = fs.realpathSync(probe);
  } catch {
    // Keep resolved path.
  }

  let best: MountEntry | null = null;
  for (const m of mounts) {
    const mp = m.mountPoint;
    if (mp === '/' || probe === mp || probe.startsWith(mp.endsWith('/') ? mp : mp + '/')) {
      if (!best || mp.length > best.mountPoint.length) {
        best = m;
      }
    }
  }
  return best;
}

function isEphemeralNamedPath(resolvedPath: string): boolean {
  const distDir = path.resolve(process.cwd(), 'dist');
  const publicDir = path.resolve(process.cwd(), 'public');
  const tmpRoots = ['/tmp', '/var/tmp', '/dev/shm'];
  if (
    resolvedPath === distDir ||
    resolvedPath.startsWith(distDir + path.sep) ||
    resolvedPath === publicDir ||
    resolvedPath.startsWith(publicDir + path.sep)
  ) {
    return true;
  }
  return tmpRoots.some(t => resolvedPath === t || resolvedPath.startsWith(t + path.sep));
}

function probeDirectoryWritable(dirPath: string): boolean {
  const probeFile = path.join(dirPath, `.pms-write-probe.${process.pid}.${crypto.randomBytes(4).toString('hex')}`);
  try {
    const fd = fs.openSync(probeFile, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
    fs.closeSync(fd);
    fs.unlinkSync(probeFile);
    return true;
  } catch {
    try {
      if (fs.existsSync(probeFile)) fs.unlinkSync(probeFile);
    } catch {}
    return false;
  }
}

export function probeDirectoryDurability(
  label: string,
  dirPath: string,
  options?: {
    mounts?: MountEntry[] | null;
    skipWriteProbe?: boolean;
  }
): DirectoryDurabilityReport {
  const resolved = path.resolve(dirPath);
  const mounts = options?.mounts !== undefined ? options.mounts : readLinuxMounts();
  const mountInfoAvailable = Array.isArray(mounts) && mounts.length > 0;
  const mount = mountInfoAvailable ? findMountForPath(resolved, mounts!) : null;
  const isEphemeralPath = isEphemeralNamedPath(resolved);
  const exists = fs.existsSync(resolved);

  const fsType = mount?.fsType ?? null;
  const mountPoint = mount?.mountPoint ?? null;
  const mountedReadOnly = Boolean(mount?.options.includes('ro'));

  if (!exists) {
    return {
      label,
      path: resolved,
      exists: false,
      writable: false,
      readOnly: mountedReadOnly,
      fsType,
      mountPoint,
      mountInfoAvailable,
      isEphemeralPath,
      durability: 'missing',
      detail: `${label} directory does not exist (${resolved}).`,
    };
  }

  let isDir = false;
  try {
    isDir = fs.statSync(resolved).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    return {
      label,
      path: resolved,
      exists: true,
      writable: false,
      readOnly: true,
      fsType,
      mountPoint,
      mountInfoAvailable,
      isEphemeralPath,
      durability: 'read_only',
      detail: `${label} path is not a directory (${resolved}).`,
    };
  }

  const writable = mountedReadOnly
    ? false
    : options?.skipWriteProbe
      ? (() => {
          try {
            fs.accessSync(resolved, fs.constants.R_OK | fs.constants.W_OK);
            return true;
          } catch {
            return false;
          }
        })()
      : probeDirectoryWritable(resolved);

  if (mountedReadOnly || !writable) {
    return {
      label,
      path: resolved,
      exists: true,
      writable: false,
      readOnly: true,
      fsType,
      mountPoint,
      mountInfoAvailable,
      isEphemeralPath,
      durability: 'read_only',
      detail: mountedReadOnly
        ? `${label} is on a read-only mount (${mountPoint || resolved}).`
        : `${label} directory is not writable (${resolved}).`,
    };
  }

  if (isEphemeralPath || (fsType && EPHEMERAL_FS_TYPES.has(fsType))) {
    return {
      label,
      path: resolved,
      exists: true,
      writable: true,
      readOnly: false,
      fsType,
      mountPoint,
      mountInfoAvailable,
      isEphemeralPath,
      durability: 'ephemeral',
      detail: isEphemeralPath
        ? `${label} points to an ephemeral/web-served path (${resolved}); data may be lost on restart.`
        : `${label} resides on ${fsType} mount "${mountPoint}"; durability is ephemeral.`,
    };
  }

  // Only classify as verified_persistent_mount when mount metadata shows a dedicated
  // (non-root) persistent block/network filesystem mountpoint.
  if (
    mountInfoAvailable &&
    mountPoint &&
    mountPoint !== '/' &&
    fsType &&
    PERSISTENT_BLOCK_OR_NET_FS_TYPES.has(fsType)
  ) {
    return {
      label,
      path: resolved,
      exists: true,
      writable: true,
      readOnly: false,
      fsType,
      mountPoint,
      mountInfoAvailable,
      isEphemeralPath,
      durability: 'verified_persistent_mount',
      detail: `${label} writable on dedicated ${fsType} mount "${mountPoint}".`,
    };
  }

  return {
    label,
    path: resolved,
    exists: true,
    writable: true,
    readOnly: false,
    fsType,
    mountPoint,
    mountInfoAvailable,
    isEphemeralPath,
    durability: 'unverified_mount',
    detail: mountInfoAvailable
      ? `${label} is writable (${resolved}) on mount "${mountPoint || '/'}" (${fsType || 'unknown'}), which is not a dedicated persistent volume mount — verify host persistence.`
      : `${label} is writable (${resolved}), but OS mount information is unavailable — persistence cannot be verified.`,
  };
}

export function checkAllStorageDurability(params: {
  dbDataDir?: string | null;
  attachmentsDir: string;
  backupDir: string;
  remoteBackupDir?: string | null;
  isProduction?: boolean;
  mounts?: MountEntry[] | null;
  skipWriteProbe?: boolean;
}): SystemStorageDurabilityReport {
  const mounts = params.mounts !== undefined ? params.mounts : readLinuxMounts();
  const mountInfoAvailable = Array.isArray(mounts) && mounts.length > 0;
  const opts = { mounts, skipWriteProbe: params.skipWriteProbe };

  const database = params.dbDataDir
    ? probeDirectoryDurability('Database', params.dbDataDir, opts)
    : null;
  const attachments = probeDirectoryDurability('Attachments', params.attachmentsDir, opts);
  const localBackups = probeDirectoryDurability('Local Backups', params.backupDir, opts);
  const remoteBackup = params.remoteBackupDir
    ? probeDirectoryDurability('Remote Backup Vault', params.remoteBackupDir, opts)
    : null;

  const all = [database, attachments, localBackups, remoteBackup].filter(
    (r): r is DirectoryDurabilityReport => Boolean(r)
  );
  const hasError = all.some(r => r.durability === 'missing' || r.durability === 'read_only' || (params.isProduction && r.durability === 'ephemeral'));
  const hasWarning = !hasError && all.some(r => r.durability === 'unverified_mount' || r.durability === 'ephemeral');

  const overallStatus: 'ok' | 'warning' | 'error' = hasError ? 'error' : hasWarning ? 'warning' : 'ok';
  const summary = all.map(r => `${r.label}=${r.durability}`).join(', ');

  return {
    mountInfoAvailable,
    database,
    attachments,
    localBackups,
    remoteBackup,
    overallStatus,
    summary,
  };
}

/** Checks core PostgreSQL/PGlite files expected in an initialized data directory. */
export function verifyExistingDatabaseLayout(dbDataDir: string): {
  ok: boolean;
  missing: string[];
} {
  const resolved = path.resolve(dbDataDir);
  const required = ['PG_VERSION', 'base', 'global'];
  const missing: string[] = [];
  if (!fs.existsSync(resolved)) {
    return { ok: false, missing: ['directory', ...required] };
  }
  for (const rel of required) {
    if (!fs.existsSync(path.join(resolved, rel))) {
      missing.push(rel);
    }
  }
  return { ok: missing.length === 0, missing };
}
