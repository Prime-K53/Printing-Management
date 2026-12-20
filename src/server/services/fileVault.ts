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
  fs.mkdirSync(companyDir, { recursive: true });
  fs.writeFileSync(resolved, buffer);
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
