import type { ServerConfig } from '../config.ts';

export type ReadinessState = 'ready' | 'missing' | 'placeholder';

export interface SupabaseReadiness {
  supabaseUrl: ReadinessState;
  publishableKey: ReadinessState;
  jwksUrl: ReadinessState;
  secretKey: ReadinessState;
  databaseUrl: ReadinessState;
  storageBucket: ReadinessState;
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
  >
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
