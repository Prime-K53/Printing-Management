import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';

export type DatabaseSslMode = 'auto' | 'require' | 'disable';

export interface ServerConfig {
  port: number;
  nodeEnv: string;
  appUrl: string;
  databaseUrl: string | null;
  databaseSsl: DatabaseSslMode;
  databasePoolMax: number;
  dbDataDir: string;
  attachmentsDir: string;
  supabaseUrl: string;
  supabasePublishableKey: string;
  supabaseSecretKey: string;
  supabaseJwksUrl: string;
  supabaseStorageBucket: string | null;
  authSessionSecret: string;
  sessionTtlSeconds: number;
  idleTimeoutSeconds: number;
  cookieName: string;
  isProduction: boolean;
  twilioAuthToken: string | null;
  twilioAccountSid: string | null;
  twilioFromNumber: string | null;
  twilioMessagingServiceSid: string | null;
  twilioWhatsAppFrom: string | null;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number.parseInt(raw || '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseSslMode(raw: string | undefined): DatabaseSslMode {
  const v = (raw || '').trim().toLowerCase();
  if (v === 'disable' || v === 'off' || v === 'false' || v === '0') return 'disable';
  if (v === 'require' || v === 'on' || v === 'true' || v === '1') return 'require';
  return 'auto';
}

export function resolveDatabaseSsl(
  connectionString: string,
  sslMode: DatabaseSslMode
): false | { rejectUnauthorized: boolean } {
  if (sslMode === 'disable') return false;
  const rejectUnauthorized =
    (process.env.DATABASE_SSL_REJECT_UNAUTHORIZED || '').trim().toLowerCase() === 'true';
  if (sslMode === 'require') return { rejectUnauthorized };
  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname.toLowerCase();
    const urlSslMode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
    if (urlSslMode === 'disable') return false;
    if (
      urlSslMode === 'require' ||
      urlSslMode === 'verify-ca' ||
      urlSslMode === 'verify-full' ||
      host.includes('.supabase.co') ||
      host.includes('.supabase.com') ||
      (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1')
    ) {
      return { rejectUnauthorized };
    }
    return false;
  } catch {
    return connectionString.includes('supabase') ? { rejectUnauthorized } : false;
  }
}

export function resolveAuthSessionSecret(): string {
  const envSecret = (process.env.AUTH_SESSION_SECRET || '').trim();
  if (envSecret) return envSecret;
  return crypto
    .createHash('sha256')
    .update(process.env.SUPABASE_SECRET_KEY || process.cwd() || 'pms-dev-local-fallback')
    .digest('hex');
}

export function loadServerConfig(): ServerConfig {
  const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const nodeEnv = (process.env.NODE_ENV || 'development').trim();
  const isProduction = nodeEnv === 'production';

  // Fail fast in production if critical session secret is not explicitly provided.
  if (isProduction) {
    const missing: string[] = [];
    if (!process.env.AUTH_SESSION_SECRET?.trim()) missing.push('AUTH_SESSION_SECRET');
    if (missing.length > 0) {
      throw new Error(
        `[config] Refusing to start in production without: ${missing.join(', ')}. ` +
          'Set these environment variables to strong random values.'
      );
    }
    if (!process.env.TOTP_ENC_KEY?.trim()) {
      console.warn('[config] TOTP_ENC_KEY is not set; secretCrypto will derive its key from AUTH_SESSION_SECRET.');
    }
  }

  const explicitPort =
    process.env.PMS_PORT ||
    process.env.DEFAULT_APP_PORT ||
    (process.env.PORT && process.env.PORT !== process.env.NGINX_PORT ? process.env.PORT : '');

  const databaseUrl =
    (process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '').trim() || null;

  return {
    port: parsePositiveInt(explicitPort, 3000),
    nodeEnv,
    appUrl: (process.env.APP_URL || 'http://localhost:3000').trim(),
    databaseUrl,
    databaseSsl: parseSslMode(process.env.DATABASE_SSL),
    databasePoolMax: parsePositiveInt(process.env.DATABASE_POOL_MAX, 10),
    dbDataDir: (process.env.PMS_PG_DATA_DIR || path.resolve(process.cwd(), '.data', 'pms-pg')).trim(),
    attachmentsDir: (
      process.env.PMS_ATTACHMENTS_DIR || path.resolve(process.cwd(), '.data', 'attachments')
    ).trim(),
    supabaseUrl,
    supabasePublishableKey: (process.env.SUPABASE_PUBLISHABLE_KEY || '').trim(),
    supabaseSecretKey: (process.env.SUPABASE_SECRET_KEY || '').trim(),
    supabaseJwksUrl: (
      process.env.SUPABASE_JWKS_URL ||
      (supabaseUrl ? `${supabaseUrl}/auth/v1/.well-known/jwks.json` : '')
    ).trim(),
    supabaseStorageBucket: (process.env.SUPABASE_STORAGE_BUCKET || '').trim() || null,
    authSessionSecret: resolveAuthSessionSecret(),
    sessionTtlSeconds: parsePositiveInt(process.env.AUTH_SESSION_TTL_SECONDS, 60 * 60 * 12),
    idleTimeoutSeconds: parsePositiveInt(process.env.AUTH_IDLE_TIMEOUT_SECONDS, 60 * 60 * 2),
    cookieName: 'pms_session',
    isProduction,
    twilioAuthToken: (process.env.TWILIO_AUTH_TOKEN || '').trim() || null,
    twilioAccountSid: (process.env.TWILIO_ACCOUNT_SID || '').trim() || null,
    twilioFromNumber: (process.env.TWILIO_FROM_NUMBER || '').trim() || null,
    twilioMessagingServiceSid: (process.env.TWILIO_MESSAGING_SERVICE_SID || '').trim() || null,
    twilioWhatsAppFrom: (process.env.TWILIO_WHATSAPP_FROM || '').trim() || null,
  };
}
