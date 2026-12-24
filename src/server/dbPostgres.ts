import pg from 'pg';
import type { Transaction } from '@electric-sql/pglite';
import { migrateUp, type SqlExecutor } from '../../db/migrator.ts';
import { resolveDatabaseSsl, type ServerConfig } from './config.ts';
import type { DatabaseDriver, DatabaseTransaction, ServerDatabase } from './db.ts';
import { createCompanyInTx, seedDemoWorkspaceIfEmpty } from './db.ts';

interface PgQueryResult<R = any> {
  rows: R[];
  rowCount?: number | null;
}

interface PgPoolClient {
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
  /** Run SQL migrations on startup using a single pinned pool connection. */
  runMigrations?: boolean;
  /** Seed initial demo workspace when empty (only intended for non-production). */
  seedDemo?: boolean;
  /**
   * TEST-ONLY. When set, every transaction sets `search_path` to this schema
   * (then `public`) so an isolated harness can run against a disposable schema
   * and drop it wholesale on teardown. Ignored when unset (production default).
   */
  schema?: string;
}

async function probeCanSetAppRole(client: PgPoolClient): Promise<boolean> {
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE pms_app_role');
    await client.query('ROLLBACK');
    return true;
  } catch {
    await client.query('ROLLBACK').catch(() => undefined);
    return false;
  }
}

async function ensurePostgresRuntimeRoles(client: PgPoolClient): Promise<boolean> {
  if (await probeCanSetAppRole(client)) {
    return true;
  }

  // Managed PostgreSQL / Supabase connections (e.g. postgres.<ref>) can create
  // or own pms_app_role, yet still need explicit role membership granted to
  // CURRENT_USER before `SET LOCAL ROLE pms_app_role` succeeds.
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

  return probeCanSetAppRole(client);
}

/**
 * Cloud / Production / Test PostgreSQL driver (`pg.Pool`).
 *
 * Compatible with Supabase direct and pooled PostgreSQL connections:
 * - Resolves TLS automatically for remote/Supabase hosts.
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
  {
    const bootClient = await pool.connect();
    try {
      if (options.schema) {
        await bootClient.query(`SELECT set_config('search_path', $1, false)`, [`${options.schema}, public`]);
      }
      if (options.runMigrations) {
        if (options.connectionString.includes('pooler.supabase.com') && /:6543(\/|$|\?)/.test(options.connectionString)) {
          console.warn(
            '[dbPostgres] Running migrations over Supabase transaction pooler (:6543). Prefer direct/session connection (:5432) for DDL migrations or set SKIP_DB_MIGRATIONS=1.'
          );
        }
        const pinnedExecutor: SqlExecutor = {
          async exec(sql: string) {
            await bootClient.query(sql);
          },
          async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
            const res = await bootClient.query(sql, params as any[]);
            return { rows: res.rows as T[] };
          },
        };
        await migrateUp(pinnedExecutor);
      }
      canSetAppRole = await ensurePostgresRuntimeRoles(bootClient);
      if (!canSetAppRole) {
        console.warn(
          '[dbPostgres] Connected role cannot assume pms_app_role; relying on FORCE ROW LEVEL SECURITY and transaction GUC scoping.'
        );
      }
    } finally {
      bootClient.release();
    }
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