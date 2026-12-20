import 'dotenv/config';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { loadServerConfig, resolveDatabaseSsl } from '../src/server/config.ts';
import { loadMigrations } from '../db/migrator.ts';
import {
  evaluateSupabaseReadiness,
  quotePublicTableIdent,
} from '../src/server/lib/supabaseCheck.ts';

const PgPool = (pg as unknown as { Pool: new (config: Record<string, unknown>) => any }).Pool;

async function main() {
  const config = loadServerConfig();
  const readiness = evaluateSupabaseReadiness(config);

  console.log('--- Supabase Configuration Readiness ---');
  for (const [key, state] of Object.entries(readiness)) {
    console.log(`  ${key}: ${state}`);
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
      const exists = (buckets || []).some(b => b.name === config.supabaseStorageBucket);
      console.log(
        `[Storage] Bucket "${config.supabaseStorageBucket}": ${exists ? 'FOUND' : 'NOT CREATED YET'}`
      );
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
    const tablesRes = await pool.query(
      `SELECT tablename
         FROM pg_tables
        WHERE schemaname = 'public'
        ORDER BY tablename ASC`
    );
    const tables: string[] = tablesRes.rows.map((r: { tablename: string }) => r.tablename);
    console.log(`\n[Database] Connected! Public tables found: ${tables.length}`);

    if (tables.length === 0) {
      console.log(
        `  Database is empty and ready for the ${loadMigrations().length} migrations in db/migrations/.`
      );
      console.log(
        '  Start the app (npm run dev / npm start) once you approve applying migrations, and they will run automatically.'
      );
    } else {
      console.log(`  Sample tables: ${tables.slice(0, 10).join(', ')}`);
      const firstTable = tables[0];
      const safeIdent = quotePublicTableIdent(firstTable);
      const countRes = await pool.query(`SELECT COUNT(*)::text AS cnt FROM ${safeIdent}`);
      console.log(`  Row count in "${firstTable}": ${countRes.rows[0]?.cnt ?? '0'}`);
      console.log('  (Read-only check completed — no tables or rows were changed.)');
    }
  } finally {
    await pool.end();
  }
}

main().catch(err => {
  console.error('[supabase:check] Error:', err?.message || String(err));
  process.exit(1);
});
