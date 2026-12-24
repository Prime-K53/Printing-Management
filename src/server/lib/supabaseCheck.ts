import type { ServerConfig } from '../config.ts';

export type ReadinessState = 'ready' | 'missing' | 'placeholder';

export type SupabasePoolMode = 'transaction_pooler' | 'session_or_direct' | 'unknown';

export interface SupabaseReadiness {
  supabaseUrl: ReadinessState;
  publishableKey: ReadinessState;
  jwksUrl: ReadinessState;
  secretKey: ReadinessState;
  databaseUrl: ReadinessState;
  storageBucket: ReadinessState;
  publicCatalogBucket: ReadinessState;
}

/**
 * Detects whether a database URL still contains an unedited placeholder token
 * such as `[YOUR-DATABASE-PASSWORD]`.
 */
export function hasDatabasePasswordPlaceholder(url: string | null | undefined): boolean {
  if (!url) return false;
  return /\[YOUR[-_ ]?(?:DATABASE[-_ ]?)?PASSWORD\]/i.test(url);
}

/**
 * Identifies Supabase transaction-mode pooler URLs (port 6543) vs session/direct
 * PostgreSQL connections without exposing credentials.
 */
export function detectSupabasePoolMode(url: string | null | undefined): SupabasePoolMode {
  if (!url || !url.trim()) return 'unknown';
  try {
    const parsed = new URL(url.trim());
    const host = parsed.hostname.toLowerCase();
    const port = parsed.port || '5432';
    if (host.includes('pooler.supabase.com') && port === '6543') {
      return 'transaction_pooler';
    }
    if (parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:') {
      return 'session_or_direct';
    }
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Ensures confidential ERP documents and public catalogue images never share one bucket. */
export function validateDistinctBuckets(
  privateBucket: string | null | undefined,
  publicBucket: string | null | undefined
): { ok: boolean; reason: string | null } {
  const priv = (privateBucket || '').trim();
  const pub = (publicBucket || '').trim();
  if (priv && pub && priv === pub) {
    return {
      ok: false,
      reason: 'Private attachment bucket and public catalogue bucket must use different names.',
    };
  }
  return { ok: true, reason: null };
}

/**
 * Classifies Supabase configuration values as ready, missing, or placeholder
 * without ever returning or logging any secret value.
 */
export function evaluateSupabaseReadiness(
  config: Pick<
    ServerConfig,
    | 'supabaseUrl'
    | 'supabasePublishableKey'
    | 'supabaseJwksUrl'
    | 'supabaseSecretKey'
    | 'databaseUrl'
    | 'supabaseStorageBucket'
  > & { supabasePublicCatalogBucket?: string | null }
): SupabaseReadiness {
  const classify = (val: string | null | undefined): ReadinessState =>
    val && val.trim().length > 0 ? 'ready' : 'missing';

  let databaseUrl: ReadinessState = classify(config.databaseUrl);
  if (databaseUrl === 'ready' && hasDatabasePasswordPlaceholder(config.databaseUrl)) {
    databaseUrl = 'placeholder';
  }

  return {
    supabaseUrl: classify(config.supabaseUrl),
    publishableKey: classify(config.supabasePublishableKey),
    jwksUrl: classify(config.supabaseJwksUrl),
    secretKey: classify(config.supabaseSecretKey),
    databaseUrl,
    storageBucket: classify(config.supabaseStorageBucket),
    publicCatalogBucket: classify(config.supabasePublicCatalogBucket ?? null),
  };
}

/**
 * Builds a safe SQL identifier for read-only row previews (strips anything
 * outside standard lowercase/uppercase letters, digits, and underscores).
 */
export function quotePublicTableIdent(tableName: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tableName)) {
    throw new Error(`Unsafe table identifier: ${tableName}`);
  }
  return `"public"."${tableName}"`;
}
