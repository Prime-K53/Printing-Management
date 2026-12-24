import 'dotenv/config';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { loadServerConfig, resolveDatabaseSsl } from '../src/server/config.ts';
import { loadMigrations } from '../db/migrator.ts';
import {
  detectSupabasePoolMode,
  evaluateSupabaseReadiness,
  quotePublicTableIdent,
  validateDistinctBuckets,
} from '../src/server/lib/supabaseCheck.ts';

const PgPool = (pg as unknown as { Pool: new (config: Record<string, unknown>) => any }).Pool;

async function main() {
  const config = loadServerConfig();
  const readiness = evaluateSupabaseReadiness(config);

  console.log('--- Supabase Configuration Readiness ---');
  for (const [key, state] of Object.entries(readiness)) {
    console.log(`  ${key}: ${state}`);
  }
  console.log(`  poolMode: ${detectSupabasePoolMode(config.databaseUrl)}`);
  const bucketCheck = validateDistinctBuckets(
    config.supabaseStorageBucket,
    config.supabasePublicCatalogBucket
  );
  if (!bucketCheck.ok) {
    console.log(`  [FAIL] ${bucketCheck.reason}`);
    process.exitCode = 1;
  }

  // 1. Check public HTTPS Auth & JWKS endpoints (non-secret).
  if (readiness.supabaseUrl === 'ready' && readiness.jwksUrl === 'ready') {
    const jwksRes = await fetch(config.supabaseJwksUrl);
    console.log(`\n[Auth JWKS] ${jwksRes.ok ? 'OK' : 'FAILED'} (HTTP ${jwksRes.status})`);

    if (readiness.publishableKey === 'ready') {
      const settingsRes = await fetch(`${config.supabaseUrl}/auth/v1/settings`, {
        headers: { apikey: config.supabasePublishableKey },
      });
      console.log(`[Auth Settings] ${settingsRes.ok ? 'OK' : 'FAILED'} (HTTP ${settingsRes.status})`);
    }
  } else {
    console.log('\n[Auth] Skipping remote check (SUPABASE_URL or SUPABASE_JWKS_URL not set).');
  }

  // 2. Check Storage bucket (only if SUPABASE_SECRET_KEY & bucket are set).
  if (readiness.secretKey === 'ready' && readiness.storageBucket === 'ready' && config.supabaseStorageBucket) {
    const admin = createClient(config.supabaseUrl, config.supabaseSecretKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: buckets, error } = await admin.storage.listBuckets();
    if (error) {
      console.log(`[Storage] FAILED: ${error.message}`);
    } else {
      const bucket = (buckets || []).find(b => b.name === config.supabaseStorageBucket);
      console.log(
        `[Storage] Bucket "${config.supabaseStorageBucket}": ${bucket ? `FOUND (public=${Boolean(bucket.public)})` : 'NOT CREATED YET'}`
      );
      if (bucket?.public) {
        console.log('  [FAIL] Bucket MUST be private (public=false) to protect confidential ERP attachments!');
        process.exitCode = 1;
      }
    }
  } else {
    console.log('[Storage] Skipping bucket check (add SUPABASE_SECRET_KEY to .env first).');
  }

  // 3. Check Postgres connection read-only (never modifies data or schema).
  if (readiness.databaseUrl !== 'ready' || !config.databaseUrl) {
    const reason =
      readiness.databaseUrl === 'placeholder'
        ? 'DATABASE_URL still contains [YOUR-DATABASE-PASSWORD] placeholder.'
        : 'DATABASE_URL is not set in .env.';
    console.log(`\n[Database] Skipping Postgres check — ${reason}`);
    console.log(
      `  App migrations waiting in db/migrations/: ${loadMigrations().length} migrations (will run automatically on startup once DATABASE_URL is configured).`
    );
    return;
  }

  const ssl = resolveDatabaseSsl(config.databaseUrl, config.databaseSsl);
  const pool = new PgPool({
    connectionString: config.databaseUrl,
    max: 1,
    connectionTimeoutMillis: 10_000,
    ...(ssl === false ? {} : { ssl }),
  });

  try {
    const verRes = await pool.query(`SELECT version() AS ver, current_user AS usr`);
    console.log(`\n[Database] Connected as "${verRes.rows[0]?.usr}"`);
    console.log(`  Version: ${verRes.rows[0]?.ver}`);

    const tablesRes = await pool.query(
      `SELECT tablename
         FROM pg_tables
        WHERE schemaname = 'public'
        ORDER BY tablename ASC`
    );
    const tables: string[] = tablesRes.rows.map((r: { tablename: string }) => r.tablename);
    console.log(`  Public tables found: ${tables.length}`);

    if (tables.length === 0) {
      console.log(
        `  Database is empty and ready for the ${loadMigrations().length} migrations in db/migrations/.`
      );
      return;
    }

    // Read-only security & schema governance audit
    const migRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt, MAX(version) AS latest FROM schema_migrations`
    ).catch(() => ({ rows: [{ cnt: 0, latest: null }] }));
    console.log(
      `  schema_migrations: applied=${migRes.rows[0]?.cnt}, latest=${migRes.rows[0]?.latest}, disk=${loadMigrations().length}`
    );

    const rlsAudit = await pool.query(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
             EXISTS (
               SELECT 1 FROM information_schema.columns col
                WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'company_id'
             ) AS has_company_id,
             (SELECT COUNT(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policy_count
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
    `);
    const tenantNoRls = rlsAudit.rows.filter((r: any) => r.has_company_id && !r.relrowsecurity).map((r: any) => r.relname);
    const tenantNoForce = rlsAudit.rows.filter((r: any) => r.has_company_id && !r.relforcerowsecurity).map((r: any) => r.relname);
    const tenantNoPolicy = rlsAudit.rows.filter((r: any) => r.has_company_id && r.policy_count === 0).map((r: any) => r.relname);
    console.log(`  Tenant tables missing RLS: ${tenantNoRls.length}${tenantNoRls.length ? ' -> ' + tenantNoRls.join(', ') : ''}`);
    console.log(`  Tenant tables missing FORCE RLS: ${tenantNoForce.length}${tenantNoForce.length ? ' -> ' + tenantNoForce.join(', ') : ''}`);
    console.log(`  Tenant tables missing policies: ${tenantNoPolicy.length}${tenantNoPolicy.length ? ' -> ' + tenantNoPolicy.join(', ') : ''}`);

    const exposedGrants = await pool.query(`
      SELECT grantee, table_name, COUNT(*)::int AS privs
        FROM information_schema.role_table_grants
       WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated')
       GROUP BY grantee, table_name
    `);
    console.log(`  Direct anon/authenticated table grants: ${exposedGrants.rows.length}`);

    const mbGrants = await pool.query(`
      SELECT grantee, privilege_type
        FROM information_schema.role_table_grants
       WHERE table_schema = 'public' AND table_name = 'migration_batches' AND grantee = 'pms_app_role'
    `);
    console.log(`  pms_app_role grants on migration_batches: ${mbGrants.rows.length}`);

    const secDefs = await pool.query(`
      SELECT p.proname, p.proconfig
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.prosecdef = TRUE
       ORDER BY p.proname
    `);
    const badSecDef = secDefs.rows.filter(
      (f: any) => !Array.isArray(f.proconfig) || !f.proconfig.some((c: string) => c.startsWith('search_path='))
    );
    console.log(`  SECURITY DEFINER functions: ${secDefs.rows.length} (missing search_path: ${badSecDef.length})`);

    const hasFailures =
      tenantNoRls.length > 0 ||
      tenantNoForce.length > 0 ||
      tenantNoPolicy.length > 0 ||
      exposedGrants.rows.length > 0 ||
      mbGrants.rows.length > 0 ||
      badSecDef.length > 0;
    if (hasFailures) {
      console.log('  [FAIL] One or more PostgreSQL security checks failed.');
      process.exitCode = 1;
    } else {
      console.log('  [PASS] All read-only RLS, grant, SECURITY DEFINER, and migration_batches checks passed.');
    }

    const firstTable = tables[0];
    const safeIdent = quotePublicTableIdent(firstTable);
    const countRes = await pool.query(`SELECT COUNT(*)::text AS cnt FROM ${safeIdent}`);
    console.log(`  Sample table "${firstTable}" row count: ${countRes.rows[0]?.cnt ?? '0'}`);
    console.log('  (Read-only check completed — no tables or rows were changed.)');
  } finally {
    await pool.end();
  }
}

main().catch(err => {
  console.error('[supabase:check] Error:', err?.message || String(err));
  process.exit(1);
});
