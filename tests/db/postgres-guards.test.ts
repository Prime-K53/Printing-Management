/**
 * Regression tests for Phase 5B Gate 2 database hardening guards:
 *   - G2-2: Fail-closed PostgreSQL runtime role & RLS bypass verification
 *   - G2-1: Advisory-locked migrations on a pinned connection + pre-deploy target validation
 *
 * NOTE: These are unit tests using mocked PgPoolClient instances because no
 * external PostgreSQL server is available in this container. They verify guard
 * logic and error handling; they do NOT replace real multi-process PostgreSQL
 * staging verification.
 *
 * Run: npx tsx tests/db/postgres-guards.test.ts
 */
import assert from 'node:assert/strict';
import {
  AdvisoryLockReleaseError,
  PMS_MIGRATION_ADVISORY_LOCK_ID,
  isTransactionPoolerConnection,
  runMigrationsWithAdvisoryLock,
  verifyPostgresRuntimeIsolation,
  type PgPoolClient,
  type PgQueryResult,
} from '../../src/server/dbPostgres.ts';
import { validateMigrationTarget } from '../../scripts/migrate-postgres.ts';

interface RoleMockState {
  connected: { role_name: string; rolsuper: boolean; rolbypassrls: boolean } | null;
  appRole: { role_name: string; rolsuper: boolean; rolbypassrls: boolean } | null;
  effectiveAfterSetLocal: { role_name: string; rolsuper: boolean; rolbypassrls: boolean } | null;
  canSetRole: boolean;
}

function createRoleMockClient(state: RoleMockState) {
  const executedSql: string[] = [];
  let inTx = false;
  let assumedAppRole = false;

  const client: PgPoolClient = {
    async query<R = any>(sql: string, params?: unknown[]): Promise<PgQueryResult<R>> {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      executedSql.push(normalized);

      if (normalized === 'BEGIN') {
        inTx = true;
        return { rows: [], rowCount: 0 };
      }
      if (normalized === 'ROLLBACK' || normalized === 'COMMIT') {
        inTx = false;
        assumedAppRole = false;
        return { rows: [], rowCount: 0 };
      }
      if (normalized === 'SET LOCAL ROLE pms_app_role') {
        if (!state.canSetRole) {
          throw new Error('permission denied to set role "pms_app_role"');
        }
        assert.equal(inTx, true, 'SET LOCAL ROLE must run inside a transaction');
        assumedAppRole = true;
        return { rows: [], rowCount: 0 };
      }
      if (normalized.includes('WHERE r.rolname = current_user')) {
        const row = assumedAppRole ? state.effectiveAfterSetLocal : state.connected;
        return { rows: row ? ([row] as R[]) : [], rowCount: row ? 1 : 0 };
      }
      if (normalized.includes('WHERE rolname = $1') && params?.[0] === 'pms_app_role') {
        return { rows: state.appRole ? ([state.appRole] as R[]) : [], rowCount: state.appRole ? 1 : 0 };
      }
      if (normalized.startsWith('DO $$')) {
        return { rows: [], rowCount: 0 };
      }
      throw new Error(`Unexpected SQL in role mock: ${normalized}`);
    },
    release() {},
  };

  return { client, executedSql };
}

let passed = 0;
async function runTest(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

async function main() {
  console.log('Running PostgreSQL guard unit tests (mocked PgPoolClient — NOT live PostgreSQL)...\n');

  // --- G2-2: Runtime isolation & RLS fail-closed guards ---

  await runTest('G2-2: allows least-privilege runtime role that assumes pms_app_role in production', async () => {
    const { client } = createRoleMockClient({
      connected: { role_name: 'pms_runtime', rolsuper: false, rolbypassrls: false },
      appRole: { role_name: 'pms_app_role', rolsuper: false, rolbypassrls: false },
      effectiveAfterSetLocal: { role_name: 'pms_app_role', rolsuper: false, rolbypassrls: false },
      canSetRole: true,
    });
    const res = await verifyPostgresRuntimeIsolation(client, { isProduction: true });
    assert.equal(res.canSetAppRole, true);
    assert.equal(res.connectedRole.roleName, 'pms_runtime');
    assert.equal(res.effectiveRole?.roleName, 'pms_app_role');
    assert.equal(res.warnings.length, 0);
  });

  await runTest('G2-2: fails closed in production when pms_app_role cannot be assumed and skips DDL grant bootstrap', async () => {
    const { client, executedSql } = createRoleMockClient({
      connected: { role_name: 'pms_runtime', rolsuper: false, rolbypassrls: false },
      appRole: { role_name: 'pms_app_role', rolsuper: false, rolbypassrls: false },
      effectiveAfterSetLocal: null,
      canSetRole: false,
    });
    await assert.rejects(
      () => verifyPostgresRuntimeIsolation(client, { isProduction: true }),
      /cannot assume pms_app_role/i
    );
    assert.equal(
      executedSql.some(s => s.startsWith('DO $$')),
      false,
      'Production startup must not attempt automatic role-grant DDL'
    );
  });

  await runTest('G2-2: warns and keeps running in non-production when pms_app_role cannot be assumed', async () => {
    const { client } = createRoleMockClient({
      connected: { role_name: 'dev_user', rolsuper: false, rolbypassrls: false },
      appRole: null,
      effectiveAfterSetLocal: null,
      canSetRole: false,
    });
    const res = await verifyPostgresRuntimeIsolation(client, { isProduction: false, ensureRoles: false });
    assert.equal(res.canSetAppRole, false);
    assert.equal(res.warnings.length, 1);
    assert.match(res.warnings[0], /cannot assume pms_app_role/i);
  });

  await runTest('G2-2: rejects SUPERUSER connected role in production even if SET LOCAL ROLE succeeds', async () => {
    const { client } = createRoleMockClient({
      connected: { role_name: 'postgres', rolsuper: true, rolbypassrls: false },
      appRole: { role_name: 'pms_app_role', rolsuper: false, rolbypassrls: false },
      effectiveAfterSetLocal: { role_name: 'pms_app_role', rolsuper: false, rolbypassrls: false },
      canSetRole: true,
    });
    await assert.rejects(
      () => verifyPostgresRuntimeIsolation(client, { isProduction: true }),
      /Refusing production startup with privileged PostgreSQL role.*rolsuper=true/i
    );
  });

  await runTest('G2-2: rejects BYPASSRLS connected role in production', async () => {
    const { client } = createRoleMockClient({
      connected: { role_name: 'pms_admin', rolsuper: false, rolbypassrls: true },
      appRole: { role_name: 'pms_app_role', rolsuper: false, rolbypassrls: false },
      effectiveAfterSetLocal: { role_name: 'pms_app_role', rolsuper: false, rolbypassrls: false },
      canSetRole: true,
    });
    await assert.rejects(
      () => verifyPostgresRuntimeIsolation(client, { isProduction: true }),
      /Refusing production startup with privileged PostgreSQL role.*rolbypassrls=true/i
    );
  });

  await runTest('G2-2: allows SUPERUSER role ONLY with explicit warning in non-production dev/test mode', async () => {
    const { client } = createRoleMockClient({
      connected: { role_name: 'postgres', rolsuper: true, rolbypassrls: true },
      appRole: { role_name: 'pms_app_role', rolsuper: false, rolbypassrls: false },
      effectiveAfterSetLocal: { role_name: 'pms_app_role', rolsuper: false, rolbypassrls: false },
      canSetRole: true,
    });
    const res = await verifyPostgresRuntimeIsolation(client, { isProduction: false });
    assert.equal(res.warnings.length, 1);
    assert.match(res.warnings[0], /elevated privileges.*non-production/i);

    await assert.rejects(
      () => verifyPostgresRuntimeIsolation(client, { isProduction: false, allowPrivilegedDevRole: false }),
      /disallowed by configuration/i
    );
  });

  await runTest('G2-2: unconditionally rejects pms_app_role with SUPERUSER or BYPASSRLS', async () => {
    for (const badFlags of [
      { rolsuper: true, rolbypassrls: false },
      { rolsuper: false, rolbypassrls: true },
    ]) {
      const { client } = createRoleMockClient({
        connected: { role_name: 'pms_runtime', rolsuper: false, rolbypassrls: false },
        appRole: { role_name: 'pms_app_role', ...badFlags },
        effectiveAfterSetLocal: { role_name: 'pms_app_role', ...badFlags },
        canSetRole: true,
      });
      await assert.rejects(
        () => verifyPostgresRuntimeIsolation(client, { isProduction: false }),
        /pms_app_role.*must NOT have SUPERUSER or BYPASSRLS/i
      );
    }
  });

  await runTest('G2-2: fails closed if connected role or assumed production effective role is missing from pg_roles', async () => {
    const missingConnected = createRoleMockClient({
      connected: null,
      appRole: null,
      effectiveAfterSetLocal: null,
      canSetRole: true,
    });
    await assert.rejects(
      () => verifyPostgresRuntimeIsolation(missingConnected.client, { isProduction: false }),
      /Could not determine effective PostgreSQL role privileges/i
    );

    const missingEffective = createRoleMockClient({
      connected: { role_name: 'pms_runtime', rolsuper: false, rolbypassrls: false },
      appRole: { role_name: 'pms_app_role', rolsuper: false, rolbypassrls: false },
      effectiveAfterSetLocal: null,
      canSetRole: true,
    });
    await assert.rejects(
      () => verifyPostgresRuntimeIsolation(missingEffective.client, { isProduction: true }),
      /could not verify its privileges/i
    );
  });

  // --- G2-1: Advisory-locked migrations & pooler guards ---

  await runTest('G2-1: acquires and releases pg_advisory_lock on the same pinned client around migrateFn', async () => {
    const events: string[] = [];
    const client: PgPoolClient = {
      async query(sql: string, params?: unknown[]) {
        events.push(`${sql}:${params?.[0] ?? ''}`);
        return { rows: [], rowCount: 1 };
      },
      release() {},
    };

    const res = await runMigrationsWithAdvisoryLock(client, {
      connectionString: 'postgresql://user:pass@db.example.com:5432/postgres',
      migrateFn: async executor => {
        await executor.exec('SELECT 1');
        events.push('MIGRATE_DONE');
        return { applied: ['0169'], skipped: ['0001'] };
      },
    });

    assert.equal(res.lockId, PMS_MIGRATION_ADVISORY_LOCK_ID);
    assert.equal(res.lockReleased, true);
    assert.deepEqual(res.applied, ['0169']);
    assert.deepEqual(events, [
      `SELECT pg_advisory_lock($1::bigint):${PMS_MIGRATION_ADVISORY_LOCK_ID}`,
      'SELECT 1:',
      'MIGRATE_DONE',
      `SELECT pg_advisory_unlock($1::bigint):${PMS_MIGRATION_ADVISORY_LOCK_ID}`,
    ]);
  });

  await runTest('G2-1: releases advisory lock even when migrateFn throws and preserves original error', async () => {
    const events: string[] = [];
    const client: PgPoolClient = {
      async query(sql: string) {
        events.push(sql);
        return { rows: [], rowCount: 1 };
      },
      release() {},
    };

    await assert.rejects(
      () =>
        runMigrationsWithAdvisoryLock(client, {
          connectionString: 'postgresql://user:pass@db.example.com:5432/postgres',
          migrateFn: async () => {
            throw new Error('simulated DDL failure');
          },
        }),
      /simulated DDL failure/
    );

    assert.deepEqual(events, [
      'SELECT pg_advisory_lock($1::bigint)',
      'SELECT pg_advisory_unlock($1::bigint)',
    ]);
  });

  await runTest('G2-1: throws AdvisoryLockReleaseError when unlock fails after migration succeeds', async () => {
    const client: PgPoolClient = {
      async query(sql: string) {
        if (sql.includes('pg_advisory_unlock')) {
          throw new Error('connection dropped during unlock');
        }
        return { rows: [], rowCount: 1 };
      },
      release() {},
    };

    await assert.rejects(
      () =>
        runMigrationsWithAdvisoryLock(client, {
          connectionString: 'postgresql://user:pass@db.example.com:5432/postgres',
          migrateFn: async () => ({ applied: ['0169'], skipped: [] }),
        }),
      err => {
        assert.ok(err instanceof AdvisoryLockReleaseError);
        assert.equal(err.advisoryLockReleaseFailed, true);
        return true;
      }
    );
  });

  await runTest('G2-1: preserves migration error and marks advisoryLockReleaseFailed when both fail', async () => {
    const client: PgPoolClient = {
      async query(sql: string) {
        if (sql.includes('pg_advisory_unlock')) {
          throw new Error('unlock socket closed');
        }
        return { rows: [], rowCount: 1 };
      },
      release() {},
    };

    await assert.rejects(
      () =>
        runMigrationsWithAdvisoryLock(client, {
          connectionString: 'postgresql://user:pass@db.example.com:5432/postgres',
          migrateFn: async () => {
            throw new Error('boom DDL');
          },
        }),
      err => {
        assert.match((err as Error).message, /boom DDL/);
        assert.equal((err as { advisoryLockReleaseFailed?: boolean }).advisoryLockReleaseFailed, true);
        return true;
      }
    );
  });

  await runTest('G2-1: rejects Supabase transaction pooler (:6543) and pgbouncer=true before acquiring lock', async () => {
    let queried = false;
    const client: PgPoolClient = {
      async query() {
        queried = true;
        return { rows: [], rowCount: 0 };
      },
      release() {},
    };

    assert.equal(
      isTransactionPoolerConnection('postgresql://user:pass@aws-0-eu.pooler.supabase.com:6543/postgres'),
      true
    );
    assert.equal(
      isTransactionPoolerConnection('postgresql://user:pass@db.example.com:5432/postgres?pgbouncer=true'),
      true
    );
    assert.equal(
      isTransactionPoolerConnection('postgresql://user:pass@db.example.com:5432/postgres'),
      false
    );

    await assert.rejects(
      () =>
        runMigrationsWithAdvisoryLock(client, {
          connectionString: 'postgresql://user:pass@aws-0-eu.pooler.supabase.com:6543/postgres',
        }),
      /transaction-mode connection pooler/i
    );
    assert.equal(queried, false, 'Must refuse pooler URL before sending any SQL');
  });

  await runTest('G2-1: pre-deploy migration target validator blocks unsafe targets', () => {
    assert.equal(
      validateMigrationTarget('', { confirmTarget: true, nodeEnv: 'production', pgTestFlag: false }).ok,
      false
    );
    assert.equal(
      validateMigrationTarget('http://localhost:5432/db', { confirmTarget: true, nodeEnv: 'production', pgTestFlag: false }).ok,
      false
    );
    assert.equal(
      validateMigrationTarget('postgresql://u:[YOUR-PASSWORD]@db.example.com:5432/postgres', {
        confirmTarget: true,
        nodeEnv: 'production',
        pgTestFlag: false,
      }).ok,
      false
    );
    assert.equal(
      validateMigrationTarget('postgresql://u:p@aws-0.pooler.supabase.com:6543/postgres', {
        confirmTarget: true,
        nodeEnv: 'production',
        pgTestFlag: false,
      }).ok,
      false
    );
    assert.equal(
      validateMigrationTarget('postgresql://u:p@db.staging.example.com:5432/postgres', {
        confirmTarget: false,
        nodeEnv: 'production',
        pgTestFlag: false,
      }).ok,
      false
    );
    assert.equal(
      validateMigrationTarget('postgresql://u:p@db.staging.example.com:5432/postgres', {
        confirmTarget: true,
        nodeEnv: 'test',
        pgTestFlag: false,
      }).ok,
      false
    );
    assert.equal(
      validateMigrationTarget('postgresql://u:p@localhost:5432/postgres', {
        confirmTarget: false,
        nodeEnv: 'development',
        pgTestFlag: false,
      }).ok,
      true
    );
    assert.equal(
      validateMigrationTarget('postgresql://u:p@db.staging.example.com:5432/postgres', {
        confirmTarget: true,
        nodeEnv: 'production',
        pgTestFlag: false,
      }).ok,
      true
    );
  });

  console.log(`\nAll ${passed}/${passed} PostgreSQL guard unit tests passed (mocked clients).`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
