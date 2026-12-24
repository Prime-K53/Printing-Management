import crypto from 'node:crypto';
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

export interface SignedUrlResult {
  signedUrl: string;
  expiresInSeconds: number;
  objectPath: string;
}

/** Constant-time SHA-256 verification for uploaded, downloaded, or migrated buffers. */
export function verifyBufferSha256(buffer: Buffer, expectedHex: string): boolean {
  if (!expectedHex || !/^[0-9a-f]{64}$/i.test(expectedHex)) return false;
  const actualHex = crypto.createHash('sha256').update(buffer).digest('hex');
  return crypto.timingSafeEqual(
    Buffer.from(actualHex, 'hex'),
    Buffer.from(expectedHex.toLowerCase(), 'hex')
  );
}

/**
 * Generates an expiring signed URL for a private Supabase Storage object.
 * Refuses predictable public URLs and caps expiry between 30s and 3600s.
 */
export async function createSignedCompanyFileUrl(params: {
  config: ServerConfig;
  companyId: number;
  storageKey: string;
  expiresInSeconds?: number;
  storageClientOverride?: {
    createSignedUrl(
      objectPath: string,
      expiresIn: number
    ): Promise<{ data: { signedUrl?: string } | null; error: { message: string } | null }>;
  };
}): Promise<SignedUrlResult | null> {
  const { config, companyId, storageKey, storageClientOverride } = params;
  const safeKey = sanitizeStorageFileName(storageKey);
  const objectPath = `company_${companyId}/${safeKey}`;
  const ttl = Math.max(30, Math.min(3600, Math.floor(params.expiresInSeconds ?? 300)));

  if (storageClientOverride) {
    const { data, error } = await storageClientOverride.createSignedUrl(objectPath, ttl);
    if (error || !data?.signedUrl) return null;
    return { signedUrl: data.signedUrl, expiresInSeconds: ttl, objectPath };
  }

  const supabase = createSupabaseStorageClient(config);
  if (!supabase || !config.supabaseStorageBucket) return null;
  const { data, error } = await supabase.storage
    .from(config.supabaseStorageBucket)
    .createSignedUrl(objectPath, ttl);
  if (error || !data?.signedUrl) return null;
  return { signedUrl: data.signedUrl, expiresInSeconds: ttl, objectPath };
}

export interface StorageMigrationItemResult {
  fileId: number;
  companyId: number;
  storageKey: string;
  objectPath: string;
  sizeBytes: number;
  sha256Hex: string;
  status: 'completed' | 'skipped' | 'failed' | 'pending';
  error?: string;
}

export interface StorageMigrationReport {
  dryRun: boolean;
  totalFound: number;
  completed: number;
  skipped: number;
  failed: number;
  pending: number;
  localSourcePreserved: true;
  items: StorageMigrationItemResult[];
}

export interface StorageBucketAdapter {
  upload(
    objectPath: string,
    buffer: Buffer,
    options: { contentType: string; upsert: boolean }
  ): Promise<{ error: { message: string } | null }>;
  download(
    objectPath: string
  ): Promise<{ data: { arrayBuffer(): Promise<ArrayBuffer> } | null; error: { message: string } | null }>;
}

/**
 * Retryable local -> Supabase private bucket migration.
 * - Never deletes local source files.
 * - Verifies SHA-256 of source file before upload AND re-downloads to verify object integrity.
 * - Updates `stored_files.storage_kind = 'supabase'` ONLY after read-back checksum passes.
 * - Supports `dryRun: true` and injectable `bucketAdapter` for offline rehearsal tests.
 */
export async function migrateLocalFilesToSupabase(params: {
  tx: { query: <T>(sql: string, values?: unknown[]) => Promise<{ rows: T[] }> };
  config: ServerConfig;
  companyId?: number | null;
  dryRun?: boolean;
  limit?: number;
  bucketAdapter?: StorageBucketAdapter;
}): Promise<StorageMigrationReport> {
  const dryRun = Boolean(params.dryRun);
  const limit = Math.max(1, Math.min(5000, Math.floor(params.limit ?? 500)));

  let adapter: StorageBucketAdapter | null = params.bucketAdapter ?? null;
  if (!adapter && !dryRun) {
    const supabase = createSupabaseStorageClient(params.config);
    if (!supabase || !params.config.supabaseStorageBucket) {
      throw new Error(
        'Supabase Storage is not configured (SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_STORAGE_BUCKET required).'
      );
    }
    const bucket = supabase.storage.from(params.config.supabaseStorageBucket);
    adapter = {
      upload: (objectPath, buffer, options) => bucket.upload(objectPath, buffer, options),
      download: objectPath => bucket.download(objectPath),
    };
  }

  const rowsRes = params.companyId
    ? await params.tx.query<{
        id: string;
        company_id: string;
        storage_key: string;
        content_type: string;
        size_bytes: string;
        sha256_hex: string;
      }>(
        `SELECT id::text, company_id::text, storage_key, content_type, size_bytes::text, sha256_hex
           FROM stored_files
          WHERE company_id = $1 AND storage_kind = 'local'
          ORDER BY id ASC
          LIMIT $2`,
        [params.companyId, limit]
      )
    : await params.tx.query<{
        id: string;
        company_id: string;
        storage_key: string;
        content_type: string;
        size_bytes: string;
        sha256_hex: string;
      }>(
        `SELECT id::text, company_id::text, storage_key, content_type, size_bytes::text, sha256_hex
           FROM stored_files
          WHERE storage_kind = 'local'
          ORDER BY id ASC
          LIMIT $1`,
        [limit]
      );

  const report: StorageMigrationReport = {
    dryRun,
    totalFound: rowsRes.rows.length,
    completed: 0,
    skipped: 0,
    failed: 0,
    pending: 0,
    localSourcePreserved: true,
    items: [],
  };

  for (const row of rowsRes.rows) {
    const fileId = Number(row.id);
    const companyId = Number(row.company_id);
    const safeKey = sanitizeStorageFileName(row.storage_key);
    const objectPath = `company_${companyId}/${safeKey}`;
    const expectedSha = (row.sha256_hex || '').trim().toLowerCase();
    const expectedSize = Number(row.size_bytes || 0);

    const localPath = resolveLocalFilePath(params.config.attachmentsDir, companyId, safeKey);
    if (!fs.existsSync(localPath)) {
      report.failed += 1;
      report.items.push({
        fileId,
        companyId,
        storageKey: safeKey,
        objectPath,
        sizeBytes: expectedSize,
        sha256Hex: expectedSha,
        status: 'failed',
        error: 'Local source file missing on disk',
      });
      continue;
    }

    const buf = fs.readFileSync(localPath);
    if (buf.length !== expectedSize || !verifyBufferSha256(buf, expectedSha)) {
      report.failed += 1;
      report.items.push({
        fileId,
        companyId,
        storageKey: safeKey,
        objectPath,
        sizeBytes: buf.length,
        sha256Hex: expectedSha,
        status: 'failed',
        error: 'Local source size or SHA-256 checksum mismatch',
      });
      continue;
    }

    if (dryRun) {
      report.pending += 1;
      report.items.push({
        fileId,
        companyId,
        storageKey: safeKey,
        objectPath,
        sizeBytes: buf.length,
        sha256Hex: expectedSha,
        status: 'pending',
      });
      continue;
    }

    try {
      const { error: upErr } = await adapter!.upload(objectPath, buf, {
        contentType: row.content_type || 'application/octet-stream',
        upsert: true,
      });
      if (upErr) {
        throw new Error(`Upload failed: ${upErr.message}`);
      }

      const { data: dlData, error: dlErr } = await adapter!.download(objectPath);
      if (dlErr || !dlData) {
        throw new Error(`Post-upload verification download failed: ${dlErr?.message || 'empty payload'}`);
      }
      const verifiedBuf = Buffer.from(await dlData.arrayBuffer());
      if (verifiedBuf.length !== buf.length || !verifyBufferSha256(verifiedBuf, expectedSha)) {
        throw new Error('Post-upload SHA-256 verification mismatch');
      }

      await params.tx.query(
        `UPDATE stored_files SET storage_kind = 'supabase' WHERE company_id = $1 AND id = $2`,
        [companyId, fileId]
      );

      report.completed += 1;
      report.items.push({
        fileId,
        companyId,
        storageKey: safeKey,
        objectPath,
        sizeBytes: buf.length,
        sha256Hex: expectedSha,
        status: 'completed',
      });
    } catch (err: any) {
      report.failed += 1;
      report.items.push({
        fileId,
        companyId,
        storageKey: safeKey,
        objectPath,
        sizeBytes: buf.length,
        sha256Hex: expectedSha,
        status: 'failed',
        error: err?.message || String(err),
      });
    }
  }

  return report;
}


