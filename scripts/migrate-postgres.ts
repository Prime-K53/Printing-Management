/**
 * Dedicated pre-deployment PostgreSQL migration runner (Phase 5B Gate 2 — G2-1).
 *
 * Preferred deployment workflow:
 *   1. Run this script ONCE against a direct/session PostgreSQL connection (:5432):
 *        DIRECT_URL=<secret> npx tsx scripts/migrate-postgres.ts --confirm-target
 *   2. Start all application backend instances with:
 *        SKIP_DB_MIGRATIONS=1
 *
 * Safety guarantees:
 *   - Never prints connection strings or secrets.
 *   - Refuses transaction-mode poolers (:6543 / pgbouncer=true).
 *   - Refuses non-local targets unless --confirm-target is explicitly supplied.
 *   - Refuses non-local targets in NODE_ENV=test unless PMS_PG_TEST=1 is also set.
 *   - Acquires a session-scoped PostgreSQL advisory lock on a single pinned
 *     connection and destroys the client if lock release fails.
 */
import 'dotenv/config';
import pg from 'pg';
import { loadServerConfig, resolveDatabaseSsl } from '../src/server/config.ts';
import {
  isTransactionPoolerConnection,
  runMigrationsWithAdvisoryLock,
  type PgPoolClient,
} from '../src/server/dbPostgres.ts';
import { hasDatabasePasswordPlaceholder } from '../src/server/lib/supabaseCheck.ts';

const PgPool = (
  pg as unknown as {
    Pool: new (config: Record<string, unknown>) => {
      connect(): Promise<PgPoolClient>;
      end(): Promise<void>;
    };
  }
).Pool;

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

function getArgValue(name: string): string | null {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return null;
}

function parseHostname(connectionString: string): string {
  try {
    return new URL(connectionString).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isLocalHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

export function validateMigrationTarget(
  connectionString: string,
  options: { confirmTarget: boolean; nodeEnv: string; pgTestFlag: boolean }
): { ok: true } | { ok: false; reason: string } {
  const trimmed = connectionString.trim();
  if (!trimmed) {
    return {
      ok: false,
      reason: 'No migration connection URL configured. Set DIRECT_URL, MIGRATION_DATABASE_URL, or DATABASE_URL.',
    };
  }
  if (!trimmed.startsWith('postgres://') && !trimmed.startsWith('postgresql://')) {
    return { ok: false, reason: 'Migration URL must use the postgres:// or postgresql:// scheme.' };
  }
  if (hasDatabasePasswordPlaceholder(trimmed)) {
    return { ok: false, reason: 'Migration URL appears to contain a placeholder password. Refusing to connect.' };
  }
  if (isTransactionPoolerConnection(trimmed)) {
    return {
      ok: false,
      reason:
        'Refusing to run migrations over a transaction-mode pooler (:6543 or pgbouncer=true). Use a direct/session (:5432) connection.',
    };
  }
  const host = parseHostname(trimmed);
  if (!host) {
    return { ok: false, reason: 'Migration URL could not be parsed to verify target hostname.' };
  }
  if (!isLocalHost(host)) {
    if (options.nodeEnv === 'test' && !options.pgTestFlag) {
      return {
        ok: false,
        reason: 'Refusing non-local migration while NODE_ENV=test without PMS_PG_TEST=1.',
      };
    }
    if (!options.confirmTarget) {
      return {
        ok: false,
        reason: 'Refusing non-local migration without explicit --confirm-target flag.',
      };
    }
  }
  return { ok: true };
}

async function main() {
  const config = loadServerConfig();
  const targetVersion = getArgValue('--target-version') || undefined;
  const confirmTarget = hasFlag('--confirm-target');
  const dryCheck = hasFlag('--check-only');

  const connectionSource = process.env.MIGRATION_DATABASE_URL
    ? 'MIGRATION_DATABASE_URL'
    : process.env.DIRECT_URL
      ? 'DIRECT_URL'
      : process.env.DATABASE_URL
        ? 'DATABASE_URL'
        : process.env.SUPABASE_DB_URL
          ? 'SUPABASE_DB_URL'
          : 'unset';

  const connectionString = (
    process.env.MIGRATION_DATABASE_URL ||
    process.env.DIRECT_URL ||
    process.env.DATABASE_URL ||
    process.env.SUPABASE_DB_URL ||
    ''
  ).trim();

  const validation = validateMigrationTarget(connectionString, {
    confirmTarget,
    nodeEnv: config.nodeEnv,
    pgTestFlag: process.env.PMS_PG_TEST === '1',
  });

  if (!validation.ok) {
    console.error(`[migrate:pg] ${validation.reason}`);
    process.exit(1);
  }

  console.log(`[migrate:pg] Target source=${connectionSource}, checkOnly=${dryCheck}`);
  if (dryCheck) {
    console.log('[migrate:pg] Target validation passed (no database connection opened).');
    return;
  }

  const ssl = resolveDatabaseSsl(connectionString, config.databaseSsl);
  const pool = new PgPool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 15_000,
    ...(ssl === false ? {} : { ssl }),
  });

  const client = await pool.connect();
  let destroyClient = false;
  try {
    const result = await runMigrationsWithAdvisoryLock(client, {
      connectionString,
      targetVersion,
    });
    console.log(
      JSON.stringify(
        {
          ok: true,
          lockId: result.lockId,
          lockReleased: result.lockReleased,
          appliedCount: result.applied.length,
          skippedCount: result.skipped.length,
          applied: result.applied,
        },
        null,
        2
      )
    );
  } catch (err) {
    if (err && typeof err === 'object' && (err as { advisoryLockReleaseFailed?: boolean }).advisoryLockReleaseFailed) {
      destroyClient = true;
    }
    throw err;
  } finally {
    client.release(destroyClient);
    await pool.end().catch(() => undefined);
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  process.argv[1].replace(/\\/g, '/').endsWith('scripts/migrate-postgres.ts');

if (isDirectExecution) {
  main().catch(err => {
    console.error('[migrate:pg] Migration failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
