import 'dotenv/config';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { type SqlExecutor } from '../db/migrator.ts';
import { runMigrationsWithAdvisoryLock } from '../src/server/dbPostgres.ts';
import { resolveDatabaseSsl, loadServerConfig } from '../src/server/config.ts';
import {
  detectSupabasePoolMode,
  hasDatabasePasswordPlaceholder,
} from '../src/server/lib/supabaseCheck.ts';
import {
  captureReconciliationSnapshot,
  compareReconciliationSnapshots,
  copyDatabaseDataAndReconcile,
} from '../src/server/services/supabaseMigrationService.ts';

const PgPool = (pg as unknown as { Pool: new (config: Record<string, unknown>) => any }).Pool;

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

function getArgValue(name: string): string | null {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return null;
}

async function main() {
  const config = loadServerConfig();
  const dryRun = hasFlag('--dry-run');
  const reconcileOnly = hasFlag('--reconcile-only');
  const confirmTarget = hasFlag('--confirm-target');
  const sourceDir = path.resolve(getArgValue('--source-dir') || config.dbDataDir);
  const targetUrl = (getArgValue('--target-url') || process.env.DATABASE_URL || process.env.SUPABASE_DB_URL || '').trim();

  if (!targetUrl) {
    console.error('[supabase:migrate] No target DATABASE_URL provided. Use --target-url or set DATABASE_URL.');
    process.exit(1);
  }
  if (hasDatabasePasswordPlaceholder(targetUrl)) {
    console.error('[supabase:migrate] Target URL still contains a password placeholder. Refusing to connect.');
    process.exit(1);
  }
  if (!dryRun && !reconcileOnly && !confirmTarget) {
    console.error(
      '[supabase:migrate] Refusing to write to target database without explicit --confirm-target flag (use --dry-run to preview safely).'
    );
    process.exit(1);
  }

  const poolMode = detectSupabasePoolMode(targetUrl);
  console.log(`[supabase:migrate] Target pool mode: ${poolMode}`);
  if (poolMode === 'transaction_pooler') {
    console.warn(
      '[supabase:migrate] WARNING: Transaction-mode pooler (:6543) detected. Use direct/session port (:5432) for reliable DDL and full migration.'
    );
  }

  const sourcePg = new PGlite(sourceDir);
  const ssl = resolveDatabaseSsl(targetUrl, config.databaseSsl);
  const pool = new PgPool({
    connectionString: targetUrl,
    max: 1,
    connectionTimeoutMillis: 15_000,
    ...(ssl === false ? {} : { ssl }),
  });

  const client = await pool.connect();
  const targetExec: SqlExecutor = {
    async exec(sql: string) {
      await client.query(sql);
    },
    async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
      const res = await client.query(sql, params as any[]);
      return { rows: res.rows as T[] };
    },
  };

  let destroyClient = false;
  try {
    if (reconcileOnly) {
      const sourceSnap = await captureReconciliationSnapshot(sourcePg);
      const targetSnap = await captureReconciliationSnapshot(targetExec);
      const result = compareReconciliationSnapshots(sourceSnap, targetSnap);
      console.log(JSON.stringify({ matched: result.matched, diffCount: result.diffs.length, diffs: result.diffs }, null, 2));
      if (!result.matched) process.exitCode = 1;
      return;
    }

    if (!dryRun) {
      console.log('[supabase:migrate] Applying schema migrations on target under advisory lock...');
      try {
        const migRes = await runMigrationsWithAdvisoryLock(client, { connectionString: targetUrl });
        console.log(
          `[supabase:migrate] Schema migrations (lock=${migRes.lockId}): applied=${migRes.applied.length}, skipped=${migRes.skipped.length}`
        );
      } catch (err) {
        if (err && typeof err === 'object' && (err as { advisoryLockReleaseFailed?: boolean }).advisoryLockReleaseFailed) {
          destroyClient = true;
        }
        throw err;
      }
    }

    const report = await copyDatabaseDataAndReconcile({
      source: sourcePg,
      target: targetExec,
      dryRun,
    });

    console.log(
      JSON.stringify(
        {
          dryRun: report.dryRun,
          tablesDiscovered: report.tablesDiscovered,
          tablesCopied: report.tablesCopied,
          rowsCopied: report.rowsCopied,
          skippedEmptyTables: report.skippedEmptyTables,
          sequencesSynced: report.sequencesSynced,
          cyclicTables: report.cyclicTablesDeferredConstraints,
          reconciled: report.reconciliation?.matched ?? false,
          diffs: report.reconciliation?.diffs ?? [],
        },
        null,
        2
      )
    );

    if (!dryRun && report.reconciliation && !report.reconciliation.matched) {
      console.error('[supabase:migrate] RECONCILIATION MISMATCH DETECTED — DO NOT CUT OVER!');
      process.exitCode = 1;
    }
  } finally {
    client.release(destroyClient);
    await pool.end();
    await sourcePg.close();
  }
}

main().catch(err => {
  console.error('[supabase:migrate] Error:', err?.message || String(err));
  process.exit(1);
});
