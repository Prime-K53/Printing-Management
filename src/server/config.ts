import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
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
  supabasePublicCatalogBucket?: string | null;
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

let cachedFallbackSecret: string | null = null;

function resolveDbDataDir(): string {
  return (process.env.PMS_PG_DATA_DIR || path.resolve(process.cwd(), '.data', 'pms-pg')).trim();
}

export function resolveAuthSessionSecret(dbDataDir?: string): string {
  const envSecret = (process.env.AUTH_SESSION_SECRET || '').trim();
  if (envSecret) return envSecret;

  if (cachedFallbackSecret) return cachedFallbackSecret;

  const isProd = (process.env.NODE_ENV || 'development').trim() === 'production';
  if (!isProd) {
    cachedFallbackSecret = crypto
      .createHash('sha256')
      .update(process.env.SUPABASE_SECRET_KEY || process.cwd() || 'pms-dev-local-fallback')
      .digest('hex');
    return cachedFallbackSecret;
  }

  // In production when AUTH_SESSION_SECRET is not configured, derive from
  // SUPABASE_SECRET_KEY if present, or load/create a CSPRNG secret persisted
  // with mode 0600 inside the app data directory (falling back to in-memory
  // CSPRNG on read-only filesystems).
  if (process.env.SUPABASE_SECRET_KEY?.trim()) {
    cachedFallbackSecret = crypto
      .createHash('sha256')
      .update(process.env.SUPABASE_SECRET_KEY.trim())
      .digest('hex');
    return cachedFallbackSecret;
  }

  const secretFile = path.join(dbDataDir || resolveDbDataDir(), '.auth-session-secret');
  try {
    if (fs.existsSync(secretFile)) {
      const existing = fs.readFileSync(secretFile, 'utf8').trim();
      if (existing.length >= 32) {
        cachedFallbackSecret = existing;
        return cachedFallbackSecret;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(secretFile), { recursive: true });
    fs.writeFileSync(secretFile, generated, { mode: 0o600, encoding: 'utf8' });
    cachedFallbackSecret = generated;
    return cachedFallbackSecret;
  } catch {
    cachedFallbackSecret = crypto.randomBytes(32).toString('hex');
    return cachedFallbackSecret;
  }
}

export function loadServerConfig(): ServerConfig {
  const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const nodeEnv = (process.env.NODE_ENV || 'development').trim();
  const isProduction = nodeEnv === 'production';
  const dbDataDir = resolveDbDataDir();
  const authSessionSecret = resolveAuthSessionSecret(dbDataDir);

  if (isProduction) {
    if (!process.env.AUTH_SESSION_SECRET?.trim()) {
      console.warn(
        '[config] AUTH_SESSION_SECRET is not set; using an auto-generated runtime secret. ' +
          'Set AUTH_SESSION_SECRET to a strong random value in environment secrets for stable multi-instance sessions.'
      );
    }
    if (!process.env.TOTP_ENC_KEY?.trim()) {
      console.warn('[config] TOTP_ENC_KEY is not set; secretCrypto will derive its key from the active session secret.');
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
    dbDataDir,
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
    supabasePublicCatalogBucket: (process.env.SUPABASE_PUBLIC_CATALOG_BUCKET || '').trim() || null,
    authSessionSecret,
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

export interface ProductionConfigValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

const WEAK_SECRET_PATTERNS = [
  /^(change[-_]?me|changeme|secret|password|dev|test|example|placeholder)/i,
  /^my[-_]/i,
  /your[-_]/i,
];

function isLocalhostHost(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

/**
 * Validates critical runtime configuration before starting in production.
 * Never includes secret values in error or warning messages.
 */
export function validateProductionConfig(
  config: ServerConfig,
  env: NodeJS.ProcessEnv = process.env
): ProductionConfigValidation {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!config.isProduction) {
    return { ok: true, errors, warnings };
  }

  const rawSessionSecret = (env.AUTH_SESSION_SECRET || '').trim();
  const rawSupabaseSecret = (env.SUPABASE_SECRET_KEY || '').trim();
  const rawTotpKey = (env.TOTP_ENC_KEY || '').trim();
  const rawBackupEncKey = (env.BACKUP_ENCRYPTION_KEY || '').trim();
  const rawBackupRemoteDir = (env.BACKUP_REMOTE_DIR || '').trim();

  // Always enforce session secret strength in production (embedded PGlite or PostgreSQL).
  if (config.databaseUrl) {
    if (!rawSessionSecret) {
      errors.push('AUTH_SESSION_SECRET must be set explicitly in production with PostgreSQL (DATABASE_URL).');
    } else if (rawSessionSecret.length < 32) {
      errors.push('AUTH_SESSION_SECRET must be at least 32 characters in production.');
    } else if (WEAK_SECRET_PATTERNS.some(re => re.test(rawSessionSecret))) {
      errors.push('AUTH_SESSION_SECRET appears to use a placeholder or weak value.');
    }

    if (rawSessionSecret && rawSupabaseSecret && rawSessionSecret === rawSupabaseSecret) {
      errors.push('AUTH_SESSION_SECRET must not reuse SUPABASE_SECRET_KEY.');
    }

    if (!config.databaseUrl.startsWith('postgres://') && !config.databaseUrl.startsWith('postgresql://')) {
      errors.push('DATABASE_URL must use the postgres:// or postgresql:// scheme.');
    }

    if (!isLocalhostHost(config.databaseUrl)) {
      const sslReject = (env.DATABASE_SSL_REJECT_UNAUTHORIZED || '').trim().toLowerCase();
      if (config.databaseSsl === 'disable') {
        errors.push('DATABASE_SSL=disable is not permitted for non-local production PostgreSQL connections.');
      } else if (sslReject !== 'true') {
        warnings.push(
          'DATABASE_SSL_REJECT_UNAUTHORIZED is not set to "true"; remote TLS certificates will not be strictly verified.'
        );
      }
    }
  } else if (rawSessionSecret) {
    if (rawSessionSecret.length < 32) {
      errors.push('AUTH_SESSION_SECRET must be at least 32 characters in production.');
    } else if (WEAK_SECRET_PATTERNS.some(re => re.test(rawSessionSecret))) {
      errors.push('AUTH_SESSION_SECRET appears to use a placeholder or weak value.');
    }
  } else {
    warnings.push(
      'AUTH_SESSION_SECRET is not set explicitly; using persisted runtime secret file inside PMS_PG_DATA_DIR.'
    );
  }

  if (!rawTotpKey) {
    warnings.push(
      'TOTP_ENC_KEY is not set; rotating AUTH_SESSION_SECRET will break decryption of stored TOTP and API secrets.'
    );
  } else if (rawTotpKey.length < 32) {
    warnings.push('TOTP_ENC_KEY is shorter than 32 characters; replace with a 32+ byte random secret.');
  }

  for (const optKey of ['CONTRACT_SIGNING_SECRET', 'DOCUMENT_SHARE_SECRET', 'QR_TOKEN_KEY'] as const) {
    const val = (env[optKey] || '').trim();
    if (val && (val.length < 32 || WEAK_SECRET_PATTERNS.some(re => re.test(val)))) {
      warnings.push(`${optKey} is set but shorter than 32 characters or matches a placeholder pattern.`);
    }
  }

  // Validate persistent storage paths in ALL production modes (embedded PGlite & PostgreSQL).
  const distDir = path.resolve(process.cwd(), 'dist');
  const publicDir = path.resolve(process.cwd(), 'public');
  const tmpRoots = ['/tmp', '/var/tmp'];
  const backupDirRaw = (env.BACKUP_DIR || env.PMS_BACKUP_DIR || '').trim();
  const resolvedBackupDir = backupDirRaw
    ? path.resolve(backupDirRaw)
    : path.resolve(process.cwd(), '.data', 'backups');

  const checkDir = (label: string, dirPath: string) => {
    const resolved = path.resolve(dirPath);
    if (
      resolved === distDir ||
      resolved.startsWith(distDir + path.sep) ||
      resolved === publicDir ||
      resolved.startsWith(publicDir + path.sep)
    ) {
      errors.push(`${label} must not reside inside web-served dist/ or public/ directories.`);
    }
    if (tmpRoots.some(t => resolved === t || resolved.startsWith(t + path.sep))) {
      errors.push(`${label} must not point to ephemeral temporary storage (${resolved}).`);
    }
  };

  if (!config.databaseUrl) {
    checkDir('PMS_PG_DATA_DIR', config.dbDataDir);
  }
  checkDir('PMS_ATTACHMENTS_DIR', config.attachmentsDir);
  checkDir('BACKUP_DIR', resolvedBackupDir);

  // Provider-neutral encrypted off-site replication key validation.
  if (rawBackupRemoteDir) {
    checkDir('BACKUP_REMOTE_DIR', rawBackupRemoteDir);
    if (!rawBackupEncKey || rawBackupEncKey.length < 32) {
      errors.push('BACKUP_ENCRYPTION_KEY (>=32 characters) is required when BACKUP_REMOTE_DIR is configured.');
    } else if (WEAK_SECRET_PATTERNS.some(re => re.test(rawBackupEncKey))) {
      errors.push('BACKUP_ENCRYPTION_KEY appears to use a placeholder or weak value.');
    } else if (
      (rawSessionSecret && rawBackupEncKey === rawSessionSecret) ||
      (rawTotpKey && rawBackupEncKey === rawTotpKey)
    ) {
      errors.push('BACKUP_ENCRYPTION_KEY must be independent from AUTH_SESSION_SECRET and TOTP_ENC_KEY.');
    }
  } else if (rawBackupEncKey && (rawBackupEncKey.length < 32 || WEAK_SECRET_PATTERNS.some(re => re.test(rawBackupEncKey)))) {
    warnings.push('BACKUP_ENCRYPTION_KEY is set but shorter than 32 characters or matches a placeholder pattern.');
  }

  // Partial Supabase configuration check (optional integration; fail only when half-configured).
  if (config.supabaseUrl && !config.supabaseSecretKey) {
    warnings.push('SUPABASE_URL is set without SUPABASE_SECRET_KEY; Supabase Storage and admin auth sync are disabled.');
  }
  if (config.supabaseStorageBucket && (!config.supabaseUrl || !config.supabaseSecretKey)) {
    errors.push('SUPABASE_STORAGE_BUCKET requires both SUPABASE_URL and SUPABASE_SECRET_KEY.');
  }
  if (config.supabasePublicCatalogBucket && (!config.supabaseUrl || !config.supabaseSecretKey)) {
    errors.push('SUPABASE_PUBLIC_CATALOG_BUCKET requires both SUPABASE_URL and SUPABASE_SECRET_KEY.');
  }
  if (
    config.supabaseStorageBucket &&
    config.supabasePublicCatalogBucket &&
    config.supabaseStorageBucket === config.supabasePublicCatalogBucket
  ) {
    errors.push(
      'SUPABASE_PUBLIC_CATALOG_BUCKET must be distinct from private SUPABASE_STORAGE_BUCKET to prevent exposing confidential documents.'
    );
  }
  if (
    config.databaseUrl &&
    config.databaseUrl.includes('pooler.supabase.com') &&
    /:6543(\/|$|\?)/.test(config.databaseUrl) &&
    (env.SKIP_DB_MIGRATIONS || '').trim() !== '1'
  ) {
    warnings.push(
      'DATABASE_URL targets Supabase transaction pooler (:6543) while SKIP_DB_MIGRATIONS is not "1". Run schema migrations over a direct/session connection (:5432).'
    );
  }

  // Optional SMTP configuration check (only checked when SMTP_HOST is set).
  const smtpHost = (env.SMTP_HOST || '').trim();
  if (smtpHost) {
    const smtpPort = Number(env.SMTP_PORT || 587);
    if (!Number.isInteger(smtpPort) || smtpPort <= 0 || smtpPort > 65535) {
      errors.push('SMTP_PORT must be a valid TCP port (1-65535) when SMTP_HOST is set.');
    }
    const hasUser = Boolean((env.SMTP_USER || '').trim());
    const hasPass = Boolean((env.SMTP_PASS || '').trim());
    if (hasUser !== hasPass) {
      errors.push('SMTP_USER and SMTP_PASS must both be set (or both omitted) when SMTP_HOST is configured.');
    }
  }

  const trustProxy = (env.TRUST_PROXY || '').trim().toLowerCase();
  if (trustProxy !== '1' && trustProxy !== 'true') {
    warnings.push(
      'TRUST_PROXY is not set to "1" or "true"; behind a reverse proxy, auth IP lockouts will see the proxy IP while Express req.ip trusts hop 1.'
    );
  }

  if (!config.appUrl || isLocalhostHost(config.appUrl) || config.appUrl.startsWith('http://')) {
    warnings.push('APP_URL should be set to the production HTTPS origin for strict CORS and verification links.');
  }

  if (config.supabaseUrl && !config.supabaseStorageBucket) {
    warnings.push(
      'SUPABASE_URL is set without SUPABASE_STORAGE_BUCKET; attachments will remain on local container disk.'
    );
  }

  return { ok: errors.length === 0, errors, warnings };
}

