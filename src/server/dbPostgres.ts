import pg from 'pg';
import type { Transaction } from '@electric-sql/pglite';
import { migrateUp, type SqlExecutor } from '../../db/migrator.ts';
import { resolveDatabaseSsl, type ServerConfig } from './config.ts';
import type { DatabaseDriver, DatabaseTransaction, ServerDatabase } from './db.ts';
import { createCompanyInTx, seedDemoWorkspaceIfEmpty } from './db.ts';

export interface PgQueryResult<R = any> {
  rows: R[];
  rowCount?: number | null;
}

export interface PgPoolClient {
  query<R = any>(sql: string, params?: unknown[]): Promise<PgQueryResult<R>>;
  release(err?: Error | boolean): void;
}

interface PgPoolInstance {
  connect(): Promise<PgPoolClient>;
  query<R = any>(sql: string, params?: unknown[]): Promise<PgQueryResult<R>>;
  end(): Promise<void>;
  on(event: 'error', listener: (err: Error) => void): unknown;
}

const PgPool = (pg as unknown as { Pool: new (config: Record<string, unknown>) => PgPoolInstance }).Pool;

/**
 * Stable 64-bit PostgreSQL advisory lock key serializing schema migrations
 * across concurrent application instances and pre-deployment migration jobs.
 */
export const PMS_MIGRATION_ADVISORY_LOCK_ID = '784512369014785210';

export class AdvisoryLockReleaseError extends Error {
  readonly lockId: string;
  readonly advisoryLockReleaseFailed = true;

  constructor(message: string, lockId: string) {
    super(message);
    this.name = 'AdvisoryLockReleaseError';
    this.lockId = lockId;
  }
}

export interface PostgresRolePrivileges {
  roleName: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
}

export interface RuntimeIsolationCheckResult {
  connectedRole: PostgresRolePrivileges;
  appRole: PostgresRolePrivileges | null;
  effectiveRole: PostgresRolePrivileges | null;
  canSetAppRole: boolean;
  warnings: string[];
}

export interface AdvisoryLockMigrationResult {
  applied: string[];
  skipped: string[];
  lockId: string;
  lockReleased: boolean;
}

export function isTransactionPoolerConnection(connectionString: string): boolean {
  const lower = connectionString.toLowerCase();
  if (lower.includes('pooler.supabase.com') && /:6543(\/|$|\?)/.test(lower)) {
    return true;
  }
  try {
    const parsed = new URL(connectionString);
    const pgbouncer = (parsed.searchParams.get('pgbouncer') || '').toLowerCase();
    if (pgbouncer === 'true' || pgbouncer === '1') {
      return true;
    }
  } catch {
    // Ignore URL parsing issues here; pool creation/validation handles malformed URLs.
  }
  return false;
}

export async function runMigrationsWithAdvisoryLock(
  client: PgPoolClient,
  options: {
    connectionString: string;
    lockId?: string;
    migrationsDir?: string;
    targetVersion?: string;
    migrateFn?: (
      executor: SqlExecutor,
      opts?: { targetVersion?: string; migrationsDir?: string }
    ) => Promise<{ applied: string[]; skipped: string[] }>;
  }
): Promise<AdvisoryLockMigrationResult> {
  if (isTransactionPoolerConnection(options.connectionString)) {
    throw new Error(
      '[dbPostgres] Refusing to run advisory-locked DDL migrations over a transaction-mode connection pooler ' +
        '(Supabase :6543 or pgbouncer=true). Run migrations over a direct/session connection (:5432) using ' +
        'scripts/migrate-postgres.ts, and start application instances with SKIP_DB_MIGRATIONS=1.'
    );
  }

  const lockId = options.lockId || PMS_MIGRATION_ADVISORY_LOCK_ID;
  const runMigrate = options.migrateFn || migrateUp;
  let lockAcquired = false;
  let lockReleased = false;
  let primaryError: unknown = null;
  let unlockError: unknown = null;
  let migrationResult: { applied: string[]; skipped: string[] } | null = null;

  try {
    await client.query('SELECT pg_advisory_lock($1::bigint)', [lockId]);
    lockAcquired = true;

    const pinnedExecutor: SqlExecutor = {
      async exec(sql: string) {
        await client.query(sql);
      },
      async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
        const res = await client.query(sql, params as any[]);
        return { rows: res.rows as T[] };
      },
    };

    migrationResult = await runMigrate(pinnedExecutor, {
      targetVersion: options.targetVersion,
      migrationsDir: options.migrationsDir,
    });
  } catch (err) {
    primaryError = err;
  } finally {
    if (lockAcquired) {
      try {
        await client.query('SELECT pg_advisory_unlock($1::bigint)', [lockId]);
        lockReleased = true;
      } catch (err) {
        unlockError = err;
      }
    }
  }

  if (unlockError && !primaryError) {
    throw new AdvisoryLockReleaseError(
      `[dbPostgres] Migrations completed but failed to release advisory lock ${lockId}: ${
        unlockError instanceof Error ? unlockError.message : String(unlockError)
      }`,
      lockId
    );
  }

  if (primaryError) {
    if (unlockError) {
      console.error(
        `[dbPostgres] Failed to release advisory lock ${lockId} after migration error:`,
        unlockError instanceof Error ? unlockError.message : String(unlockError)
      );
      if (primaryError instanceof Error) {
        (primaryError as Error & { advisoryLockReleaseFailed?: boolean }).advisoryLockReleaseFailed = true;
      }
    }
    throw primaryError;
  }

  return {
    applied: migrationResult?.applied ?? [],
    skipped: migrationResult?.skipped ?? [],
    lockId,
    lockReleased,
  };
}

class PgTransaction implements DatabaseTransaction {
  private readonly client: PgPoolClient;

  constructor(client: PgPoolClient) {
    this.client = client;
  }

  async query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number | null }> {
    const res = await this.client.query(sql, params as any[]);
    return {
      rows: res.rows as T[],
      rowCount: typeof res.rowCount === 'number' ? res.rowCount : null,
    };
  }

  async exec(sql: string): Promise<void> {
    await this.client.query(sql);
  }
}

export interface PostgresDriverOptions {
  connectionString: string;
  /** Maximum pool size. Defaults to config.databasePoolMax (or 4 for isolated tests). */
  maxPoolSize?: number;
  /** Override SSL mode for custom test harnesses. */
  ssl?: false | { rejectUnauthorized: boolean };
  /** Fail closed unless the connection string targets an explicit test setup. */
  requireTestFlag?: boolean;
  /** Run SQL migrations on startup using an advisory-locked pinned pool connection. */
  runMigrations?: boolean;
  /** Seed initial demo workspace when empty (only intended for non-production). */
  seedDemo?: boolean;
  /** Attempt non-production role bootstrap grants if pms_app_role cannot yet be assumed. */
  ensureRoles?: boolean;
  /** Allow privileged (SUPERUSER / BYPASSRLS) connected roles in non-production dev/test mode only. */
  allowPrivilegedDevRole?: boolean;
  /**
   * TEST-ONLY. When set, every transaction sets `search_path` to this schema
   * (then `public`) so an isolated harness can run against a disposable schema
   * and drop it wholesale on teardown. Ignored when unset (production default).
   */
  schema?: string;
}

export async function queryPostgresRolePrivileges(
  client: PgPoolClient,
  roleName?: string
): Promise<PostgresRolePrivileges | null> {
  const res = roleName
    ? await client.query<{ role_name: string; rolsuper: boolean; rolbypassrls: boolean }>(
        `SELECT rolname AS role_name, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`,
        [roleName]
      )
    : await client.query<{ role_name: string; rolsuper: boolean; rolbypassrls: boolean }>(
        `SELECT current_user AS role_name, r.rolsuper, r.rolbypassrls
           FROM pg_roles r
          WHERE r.rolname = current_user`
      );
  const row = res.rows[0];
  if (!row) return null;
  return {
    roleName: String(row.role_name),
    rolsuper: Boolean(row.rolsuper),
    rolbypassrls: Boolean(row.rolbypassrls),
  };
}

async function probeCanSetAppRole(client: PgPoolClient): Promise<{
  canSetAppRole: boolean;
  effectiveRole: PostgresRolePrivileges | null;
}> {
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE pms_app_role');
    const effectiveRole = await queryPostgresRolePrivileges(client);
    await client.query('ROLLBACK');
    return { canSetAppRole: true, effectiveRole };
  } catch {
    await client.query('ROLLBACK').catch(() => undefined);
    return { canSetAppRole: false, effectiveRole: null };
  }
}

async function attemptBootstrapAppRoleGrants(client: PgPoolClient): Promise<void> {
  // Non-production dev/test convenience: managed PostgreSQL connections may
  // need explicit membership granted to CURRENT_USER before `SET LOCAL ROLE`
  // succeeds. Production deployments must pre-provision roles via migrations.
  await client
    .query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pms_app_role') THEN
          BEGIN
            CREATE ROLE pms_app_role NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
          EXCEPTION WHEN insufficient_privilege OR duplicate_object THEN NULL;
          END;
        END IF;
        BEGIN
          EXECUTE format('GRANT pms_app_role TO %I', current_user);
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
        BEGIN
          GRANT USAGE ON SCHEMA public TO pms_app_role;
          GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pms_app_role;
          GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO pms_app_role;
          GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO pms_app_role;
          -- Preserve 0160 & 0123 least-privilege boundaries even in fallback mode:
          IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'migration_batches') THEN
            REVOKE ALL ON TABLE public.migration_batches FROM pms_app_role;
          END IF;
          IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'customers') THEN
            REVOKE UPDATE ON TABLE public.customers FROM pms_app_role;
            GRANT UPDATE (
              name, company_name, customer_type, customer_segment_id, price_list_id,
              email, phone, billing_address, shipping_address,
              terms_label, credit_limit, is_tax_exempt, notes, is_active, customer_status, currency_code,
              tax_registration_number, tax_jurisdiction, exemption_certificate_number,
              exemption_certificate_expiry_date, withholding_tax_classification, balance,
              opening_balance_invoice_id, date_joined, referred_by_customer_id, updated_at,
              district_id, zone_id, location_verified_at, location_verified_by
            ) ON TABLE public.customers TO pms_app_role;
          END IF;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END $$;
    `)
    .catch(() => undefined);
}

/**
 * Verifies PostgreSQL runtime role isolation and fails closed in production
 * whenever pms_app_role cannot be assumed or when the connected or effective
 * role carries SUPERUSER or BYPASSRLS privileges.
 */
export async function verifyPostgresRuntimeIsolation(
  client: PgPoolClient,
  options: {
    isProduction: boolean;
    ensureRoles?: boolean;
    allowPrivilegedDevRole?: boolean;
  }
): Promise<RuntimeIsolationCheckResult> {
  const warnings: string[] = [];

  const connectedRole = await queryPostgresRolePrivileges(client);
  if (!connectedRole) {
    throw new Error(
      '[dbPostgres] FATAL: Could not determine effective PostgreSQL role privileges from pg_roles.'
    );
  }

  let probe = await probeCanSetAppRole(client);
  if (!probe.canSetAppRole && !options.isProduction && options.ensureRoles !== false) {
    await attemptBootstrapAppRoleGrants(client);
    probe = await probeCanSetAppRole(client);
  }

  const appRole = await queryPostgresRolePrivileges(client, 'pms_app_role');

  // Unconditional guard: pms_app_role must NEVER bypass RLS in any environment.
  if (appRole && (appRole.rolsuper || appRole.rolbypassrls)) {
    throw new Error(
      `[dbPostgres] FATAL: Role "pms_app_role" must NOT have SUPERUSER or BYPASSRLS privileges ` +
        `(rolsuper=${appRole.rolsuper}, rolbypassrls=${appRole.rolbypassrls}).`
    );
  }

  if (probe.effectiveRole && (probe.effectiveRole.rolsuper || probe.effectiveRole.rolbypassrls)) {
    throw new Error(
      `[dbPostgres] FATAL: Effective runtime role "${probe.effectiveRole.roleName}" after SET LOCAL ROLE pms_app_role ` +
        `must NOT have SUPERUSER or BYPASSRLS privileges ` +
        `(rolsuper=${probe.effectiveRole.rolsuper}, rolbypassrls=${probe.effectiveRole.rolbypassrls}).`
    );
  }

  if (!probe.canSetAppRole) {
    if (options.isProduction) {
      throw new Error(
        `[dbPostgres] FATAL: Production runtime role "${connectedRole.roleName}" cannot assume pms_app_role. ` +
          `Pre-provision pms_app_role and grant membership to "${connectedRole.roleName}" before starting in production.`
      );
    }
    warnings.push(
      `Connected role "${connectedRole.roleName}" cannot assume pms_app_role (non-production mode); ` +
        `relying on FORCE ROW LEVEL SECURITY and transaction GUC scoping.`
    );
  } else if (options.isProduction && !probe.effectiveRole) {
    throw new Error(
      '[dbPostgres] FATAL: Assumed pms_app_role in production but could not verify its privileges from pg_roles.'
    );
  }

  if (connectedRole.rolsuper || connectedRole.rolbypassrls) {
    const privDesc = `rolsuper=${connectedRole.rolsuper}, rolbypassrls=${connectedRole.rolbypassrls}`;
    if (options.isProduction) {
      throw new Error(
        `[dbPostgres] FATAL: Refusing production startup with privileged PostgreSQL role "${connectedRole.roleName}" (${privDesc}). ` +
          `Connect with a dedicated NOSUPERUSER, NOBYPASSRLS runtime role that is a member of pms_app_role.`
      );
    }
    if (options.allowPrivilegedDevRole === false) {
      throw new Error(
        `[dbPostgres] FATAL: Privileged PostgreSQL role "${connectedRole.roleName}" (${privDesc}) is disallowed by configuration.`
      );
    }
    warnings.push(
      `Connected role "${connectedRole.roleName}" has elevated privileges (${privDesc}). ` +
        `This bypasses FORCE ROW LEVEL SECURITY and is permitted ONLY in non-production dev/test mode.`
    );
  }

  return {
    connectedRole,
    appRole,
    effectiveRole: probe.effectiveRole,
    canSetAppRole: probe.canSetAppRole,
    warnings,
  };
}

/**
 * Cloud / Production / Test PostgreSQL driver (`pg.Pool`).
 *
 * Compatible with Supabase direct and pooled PostgreSQL connections:
 * - Resolves TLS automatically for remote/Supabase hosts.
 * - Uses advisory-locked migrations on a single pinned session connection.
 * - Verifies fail-closed RLS role isolation before accepting traffic.
 * - Uses transaction-local `set_config(..., true)` and `SET LOCAL ROLE` so
 *   pooled connections (including PgBouncer transaction mode) never leak tenant
 *   context across requests.
 */
export async function createPostgresServerDatabase(
  config: ServerConfig,
  options: PostgresDriverOptions
): Promise<ServerDatabase> {
  if (options.requireTestFlag && process.env.PMS_PG_TEST !== '1') {
    throw new Error('PostgreSQL test driver requires PMS_PG_TEST=1.');
  }
  if (!options.connectionString) {
    throw new Error('PostgreSQL driver requires a DATABASE_URL connection string.');
  }

  const ssl =
    options.ssl !== undefined
      ? options.ssl
      : resolveDatabaseSsl(options.connectionString, config.databaseSsl);

  const pool = new PgPool({
    connectionString: options.connectionString,
    max: options.maxPoolSize ?? (options.requireTestFlag ? 4 : config.databasePoolMax),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...(ssl === false ? {} : { ssl }),
  });

  // Ensure idle client errors do not crash the Node process asynchronously.
  pool.on('error', (err: Error) => {
    console.error('[dbPostgres] Unexpected idle pool client error:', err?.message || err);
  });

  let canSetAppRole = true;
  try {
    const bootClient = await pool.connect();
    let destroyBootClient = false;
    try {
      if (options.schema) {
        await bootClient.query(`SELECT set_config('search_path', $1, false)`, [`${options.schema}, public`]);
      }
      if (options.runMigrations) {
        if (config.isProduction) {
          console.warn(
            '[dbPostgres] Automatic startup migrations are enabled in production. ' +
              'Prefer running scripts/migrate-postgres.ts as a pre-deploy job and setting SKIP_DB_MIGRATIONS=1 on app instances.'
          );
        }
        try {
          const migResult = await runMigrationsWithAdvisoryLock(bootClient, {
            connectionString: options.connectionString,
          });
          console.log(
            `[dbPostgres] Migrations complete under advisory lock ${migResult.lockId}: ` +
              `applied=${migResult.applied.length}, skipped=${migResult.skipped.length}.`
          );
        } catch (err) {
          if (err && typeof err === 'object' && (err as { advisoryLockReleaseFailed?: boolean }).advisoryLockReleaseFailed) {
            destroyBootClient = true;
          }
          throw err;
        }
      }

      const isolation = await verifyPostgresRuntimeIsolation(bootClient, {
        isProduction: config.isProduction,
        ensureRoles: options.ensureRoles,
        allowPrivilegedDevRole: options.allowPrivilegedDevRole,
      });
      for (const warning of isolation.warnings) {
        console.warn(`[dbPostgres][warning] ${warning}`);
      }
      canSetAppRole = isolation.canSetAppRole;
    } finally {
      bootClient.release(destroyBootClient);
    }
  } catch (err) {
    await pool.end().catch(() => undefined);
    throw err;
  }

  const withTransaction = async <T>(
    configure: (tx: DatabaseTransaction) => Promise<void>,
    fn: (tx: DatabaseTransaction) => Promise<T>
  ): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (options.schema) {
        // Transaction-local search_path so the disposable schema is used and the
        // connection is unaffected outside this transaction.
        await client.query(`SELECT set_config('search_path', $1, true)`, [`${options.schema}, public`]);
      }
      const tx = new PgTransaction(client);
      await configure(tx);
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      // Roll back and always release, including when the callback throws.
      try {
        await client.query('ROLLBACK');
      } catch {
        // The connection is already unusable; releasing is still required.
      }
      throw err;
    } finally {
      client.release();
    }
  };

  const driver: DatabaseDriver = {
    async query<T = any>(sql: string, params?: unknown[]) {
      const res = await pool.query(sql, params as any[]);
      return {
        rows: res.rows as T[],
        rowCount: typeof res.rowCount === 'number' ? res.rowCount : null,
      };
    },
    async exec(sql: string) {
      await pool.query(sql);
    },
    transaction<T>(fn: (tx: DatabaseTransaction) => Promise<T>) {
      return withTransaction(async () => {}, tx => fn(tx as unknown as Parameters<typeof fn>[0]));
    },
    async close() {
      await pool.end();
    },
  };

  const db: ServerDatabase = {
    pg: driver,
    config,
    withSystemDb<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
      return withTransaction(async tx => {
        await tx.exec(`SELECT set_config('app.bypass_rls', 'on', true);`);
      }, tx => fn(tx as unknown as Parameters<typeof fn>[0]));
    },
    withCompanyDb<T>(
      companyId: number,
      fn: (tx: Transaction) => Promise<T>,
      userId?: number
    ): Promise<T> {
      if (!Number.isInteger(companyId) || companyId <= 0) {
        throw new Error('Invalid companyId for scoped transaction');
      }
      return withTransaction(async tx => {
        if (canSetAppRole) {
          await tx.exec(`SET LOCAL ROLE pms_app_role;`);
        }
        await tx.exec(`SELECT set_config('app.bypass_rls', 'off', true);`);
        await tx.query(`SELECT set_config('app.current_company_id', $1, true)`, [String(companyId)]);
        if (userId && Number.isInteger(userId) && userId > 0) {
          await tx.query(`SELECT set_config('app.user_id', $1, true)`, [String(userId)]);
        }
      }, tx => fn(tx as unknown as Parameters<typeof fn>[0]));
    },
    async createCompanyWithDefaults(params) {
      // Reuse the existing provisioning logic; no duplicated implementation.
      return driver.transaction(async tx => {
        const res = await createCompanyInTx(tx as unknown as Parameters<typeof createCompanyInTx>[0], params);
        return { companyId: res.companyId, membershipId: res.membershipId, slug: res.slug };
      });
    },
    async close() {
      await driver.close();
    },
  };

  if (options.seedDemo && !config.isProduction) {
    await seedDemoWorkspaceIfEmpty(db);
  }

  return db;
}