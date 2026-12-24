import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../config.ts';

function sanitizeStorageFileName(storageKey: string): string {
  return path.basename(storageKey).replace(/[^A-Za-z0-9._-]/g, '_');
}

function resolveLocalFilePath(attachmentsDir: string, companyId: number, storageKey: string): string {
  const baseDir = path.resolve(attachmentsDir, `company_${companyId}`);
  const safeName = sanitizeStorageFileName(storageKey);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid attachment path');
  }
  return { baseDir, resolved }.resolved;
}

function createSupabaseStorageClient(config: ServerConfig) {
  if (!config.supabaseUrl || !config.supabaseSecretKey || !config.supabaseStorageBucket) {
    return null;
  }
  return createClient(config.supabaseUrl, config.supabaseSecretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function storeCompanyFile(params: {
  config: ServerConfig;
  companyId: number;
  storageKey: string;
  buffer: Buffer;
  contentType: string;
  /** Only enabled by idempotency-key-guarded callers so retries after a mid-flight DB error succeed without duplicate objects. */
  upsert?: boolean;
}): Promise<{ storageKind: 'local' | 'supabase' }> {
  const { config, companyId, storageKey, buffer, contentType, upsert = false } = params;
  const safeKey = sanitizeStorageFileName(storageKey);
  const supabase = createSupabaseStorageClient(config);

  if (supabase && config.supabaseStorageBucket) {
    const objectPath = `company_${companyId}/${safeKey}`;
    const { error } = await supabase.storage
      .from(config.supabaseStorageBucket)
      .upload(objectPath, buffer, {
        contentType: contentType || 'application/octet-stream',
        upsert,
      });
    if (error) {
      throw new Error(`Supabase Storage upload failed: ${error.message}`);
    }
    return { storageKind: 'supabase' };
  }

  const companyDir = path.resolve(config.attachmentsDir, `company_${companyId}`);
  const resolved = resolveLocalFilePath(config.attachmentsDir, companyId, safeKey);
  fs.mkdirSync(companyDir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(companyDir, 0o700); } catch {}
  const tmpPath = `${resolved}.tmp.${process.pid}.${Math.random().toString(16).slice(2, 10)}`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
    fs.writeFileSync(fd, buffer);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    try { fs.chmodSync(tmpPath, 0o600); } catch {}
    fs.renameSync(tmpPath, resolved);
    try { fs.chmodSync(resolved, 0o600); } catch {}
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
  return { storageKind: 'local' };
}

export async function loadCompanyFileBuffer(params: {
  config: ServerConfig;
  companyId: number;
  storageKey: string;
  storageKind?: string | null;
}): Promise<Buffer | null> {
  const { config, companyId, storageKey, storageKind } = params;
  const safeKey = sanitizeStorageFileName(storageKey);

  if (storageKind === 'supabase') {
    const supabase = createSupabaseStorageClient(config);
    if (!supabase || !config.supabaseStorageBucket) {
      return null;
    }
    const objectPath = `company_${companyId}/${safeKey}`;
    const { data, error } = await supabase.storage
      .from(config.supabaseStorageBucket)
      .download(objectPath);
    if (error || !data) {
      return null;
    }
    return Buffer.from(await data.arrayBuffer());
  }

  const resolved = resolveLocalFilePath(config.attachmentsDir, companyId, safeKey);
  if (!fs.existsSync(resolved)) {
    return null;
  }
  return fs.readFileSync(resolved);
}

export async function deleteCompanyFile(params: {
  config?: ServerConfig;
  attachmentsDir: string;
  companyId: number;
  storageKey: string;
  storageKind?: string | null;
}): Promise<{ deleted: boolean; storageKind: 'local' | 'supabase' }> {
  const { config, attachmentsDir, companyId, storageKey, storageKind } = params;
  const safeKey = sanitizeStorageFileName(storageKey);

  if (storageKind === 'supabase' && config) {
    const supabase = createSupabaseStorageClient(config);
    if (supabase && config.supabaseStorageBucket) {
      const objectPath = `company_${companyId}/${safeKey}`;
      const { error } = await supabase.storage
        .from(config.supabaseStorageBucket)
        .remove([objectPath]);
      if (error) {
        console.warn('[fileVault] Failed to delete Supabase object:', error.message);
        return { deleted: false, storageKind: 'supabase' };
      }
      return { deleted: true, storageKind: 'supabase' };
    }
    return { deleted: false, storageKind: 'supabase' };
  }

  const resolved = resolveLocalFilePath(attachmentsDir, companyId, safeKey);
  if (fs.existsSync(resolved)) {
    fs.unlinkSync(resolved);
    return { deleted: true, storageKind: 'local' };
  }
  return { deleted: false, storageKind: 'local' };
}

export interface StorageHealthReport {
  mode: 'supabase' | 'local';
  status: 'ok' | 'warning' | 'error' | 'not_configured';
  writable: boolean | null;
  detail: string;
}

export function checkStorageHealth(config: ServerConfig): StorageHealthReport {
  if (config.supabaseUrl && config.supabaseSecretKey && config.supabaseStorageBucket) {
    return {
      mode: 'supabase',
      status: 'warning',
      writable: null,
      detail: `Supabase Storage bucket "${config.supabaseStorageBucket}" configured; remote bucket policies, backups and availability require live staging verification.`,
    };
  }

  const dir = path.resolve(config.attachmentsDir);
  if (!fs.existsSync(dir)) {
    if (config.isProduction && config.databaseUrl) {
      return {
        mode: 'local',
        status: 'error',
        writable: false,
        detail: `Local attachment directory does not exist and Supabase Storage is not configured (${dir}).`,
      };
    }
    return {
      mode: 'local',
      status: 'not_configured',
      writable: false,
      detail: `Local attachment directory not yet initialized (${dir}).`,
    };
  }

  try {
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK);
    if (config.isProduction && config.databaseUrl) {
      return {
        mode: 'local',
        status: 'warning',
        writable: true,
        detail: `Local attachment storage is writable (${dir}), but multi-instance production should use durable object storage (Supabase Storage) with backup replication.`,
      };
    }
    return {
      mode: 'local',
      status: 'ok',
      writable: true,
      detail: `Local attachment vault writable (${dir}).`,
    };
  } catch {
    return {
      mode: 'local',
      status: 'error',
      writable: false,
      detail: `Local attachment directory is not readable/writable (${dir}).`,
    };
  }
}

export interface AttachmentPresenceCheck {
  checkedCount: number;
  missingCount: number;
  missingSamples: string[];
}

/**
 * Cross-checks local `stored_files` records against disk so restoring a DB
 * without its attachment payloads cannot silently appear healthy.
 */
export async function verifyLocalAttachmentsOnDisk(
  tx: { query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }> },
  companyId: number | null,
  attachmentsDir: string,
  limit = 500
): Promise<AttachmentPresenceCheck> {
  const res = companyId
    ? await tx.query<{ company_id: string; storage_key: string }>(
        `SELECT company_id::text, storage_key
           FROM stored_files
          WHERE company_id = $1 AND storage_kind = 'local'
          ORDER BY id DESC
          LIMIT $2`,
        [companyId, limit]
      )
    : await tx.query<{ company_id: string; storage_key: string }>(
        `SELECT company_id::text, storage_key
           FROM stored_files
          WHERE storage_kind = 'local'
          ORDER BY id DESC
          LIMIT $1`,
        [limit]
      );

  let missingCount = 0;
  const missingSamples: string[] = [];
  for (const row of res.rows) {
    const resolved = resolveLocalFilePath(attachmentsDir, Number(row.company_id), row.storage_key);
    if (!fs.existsSync(resolved)) {
      missingCount += 1;
      if (missingSamples.length < 5) {
        missingSamples.push(`company_${row.company_id}/${sanitizeStorageFileName(row.storage_key)}`);
      }
    }
  }
  return { checkedCount: res.rows.length, missingCount, missingSamples };
}


