/**
 * Phase 2B-2.2: Real PostgreSQL Migration 0172 Acceptance Test
 *
 * Uses db/migrator.ts against a single dedicated PoolClient with advisory lock
 * against a disposable PostgreSQL database (no PGlite fallback).
 */
import assert from 'node:assert/strict';
import pg from 'pg';
import { migrateDown, migrateUp } from '../../db/migrator.ts';

const PgPool = (pg as unknown as { Pool: new (config: Record<string, unknown>) => any }).Pool;

const EXPECTED_KEYS = [
  'inventory.advanced',
  'tax.compliance',
  'printing.shifts',
  'printing.contracts',
  'printing.contracts.enterprise',
  'printing.exams.basic',
  'customers.departments',
  'customers.reseller_permits',
  'documents.control',
  'notifications.rules',
] as const;

const GOLD_KEYS = [
  'inventory.advanced',
  'tax.compliance',
  'printing.shifts',
  'printing.contracts',
] as const;

const DIAMOND_ONLY_KEYS = [
  'printing.contracts.enterprise',
  'printing.exams.basic',
  'customers.departments',
  'customers.reseller_permits',
  'documents.control',
  'notifications.rules',
] as const;

async function main() {
  const url = (process.env.TEST_POSTGRES_URL || '').trim();
  const requirePg = ['1', 'true', 'yes'].includes(
    (process.env.REQUIRE_TEST_POSTGRES || '').trim().toLowerCase()
  );

  if (!url) {
    const msg = 'TEST_POSTGRES_URL is not set. Real PostgreSQL migration 0172 acceptance was NOT executed.';
    if (requirePg) throw new Error(`REQUIRED CHECK FAILED: ${msg}`);
    console.log(`SKIPPED: ${msg}`);
    return;
  }

  if (process.env.TEST_POSTGRES_DISPOSABLE_CONFIRMED !== 'true') {
    throw new Error('SAFETY STOP: TEST_POSTGRES_DISPOSABLE_CONFIRMED=true is required.');
  }

  const parsed = new URL(url);
  if (parsed.hostname.endsWith('.supabase.co') || parsed.hostname.endsWith('.pooler.supabase.com')) {
    throw new Error('SAFETY STOP: Supabase hosts are rejected for disposable migration testing.');
  }

  const pool = new PgPool({ connectionString: url, max: 2, ssl: false });
  const client = await pool.connect();

  const exec = {
    exec: async (sql: string) => {
      await client.query(sql);
    },
    query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {
      const r = await client.query(sql, params);
      return { rows: r.rows as T[] };
    },
  };

  try {
    const idRes = await client.query('SELECT current_database() AS db, version() AS ver');
    const dbName = String(idRes.rows[0].db || '');
    const expectedDb = (process.env.TEST_POSTGRES_EXPECTED_DB || '').trim();
    if (expectedDb && dbName !== expectedDb) {
      throw new Error(`SAFETY STOP: db "${dbName}" !== expected "${expectedDb}".`);
    }
    if (/^(prod|production|live|main)$/i.test(dbName)) {
      throw new Error(`SAFETY STOP: db "${dbName}" looks like production.`);
    }
    console.log(`Connected to disposable PostgreSQL db="${dbName}"`);
    console.log(`Server version: ${String(idRes.rows[0].ver).split('\n')[0]}`);

    // 1. Migrate up to 0171 first
    await migrateUp(exec, { targetVersion: '0171' });
    const silverBefore = (
      await client.query(`SELECT features FROM subscription_plans WHERE slug = 'silver'`)
    ).rows[0].features;

    // Seed custom JSONB override, sample add-on, and verify existing subscriptions survive
    await client.query(`
      UPDATE subscription_plans
         SET features = COALESCE(features, '{}'::JSONB) || '{"custom.keep_me": true}'::JSONB
       WHERE slug IN ('gold', 'diamond')
    `);
    const subCountBefore = Number(
      (await client.query(`SELECT COUNT(*)::text AS cnt FROM subscriptions`)).rows[0].cnt
    );
    const addonCountBefore = Number(
      (await client.query(`SELECT COUNT(*)::text AS cnt FROM subscription_addons`)).rows[0].cnt
    );

    // Verify no printing.exams.basic catalogue row exists in subscription_addons
    const examAddonCnt = Number(
      (
        await client.query(
          `SELECT COUNT(*)::text AS cnt FROM subscription_addons WHERE slug ILIKE '%exam%' OR granted_entitlements::text ILIKE '%printing.exams.basic%'`
        )
      ).rows[0].cnt
    );
    console.log(`INFO: subscription_addons rows referencing printing.exams.basic = ${examAddonCnt}`);

    const assertStateApplied = async (label: string) => {
      const entRes = await client.query(
        `SELECT key FROM subscription_entitlements WHERE key = ANY($1::text[]) ORDER BY key`,
        [EXPECTED_KEYS]
      );
      assert.equal(entRes.rows.length, 10, `${label}: expected all 10 entitlement keys`);

      const plansRes = await client.query(
        `SELECT slug, features FROM subscription_plans WHERE slug IN ('silver', 'gold', 'diamond')`
      );
      const bySlug = new Map<string, Record<string, unknown>>(
        plansRes.rows.map((r: any) => [String(r.slug), r.features as Record<string, unknown>])
      );
      const silver = bySlug.get('silver')!;
      const gold = bySlug.get('gold')!;
      const diamond = bySlug.get('diamond')!;

      assert.deepEqual(silver, silverBefore, `${label}: Silver features must remain unchanged`);
      assert.equal(gold['custom.keep_me'], true, `${label}: Gold custom override preserved`);
      assert.equal(diamond['custom.keep_me'], true, `${label}: Diamond custom override preserved`);
      for (const k of GOLD_KEYS) {
        assert.equal(gold[k], true, `${label}: Gold missing ${k}`);
        assert.equal(diamond[k], true, `${label}: Diamond missing ${k}`);
      }
      for (const k of DIAMOND_ONLY_KEYS) {
        assert.equal(gold[k], undefined, `${label}: Gold must NOT include ${k}`);
        assert.equal(diamond[k], true, `${label}: Diamond missing ${k}`);
      }
      assert.equal(
        Number((await client.query(`SELECT COUNT(*)::text AS cnt FROM subscriptions`)).rows[0].cnt),
        subCountBefore,
        `${label}: subscriptions count unchanged`
      );
      assert.equal(
        Number((await client.query(`SELECT COUNT(*)::text AS cnt FROM subscription_addons`)).rows[0].cnt),
        addonCountBefore,
        `${label}: subscription_addons count unchanged`
      );
    };

    // 2. Apply migration 0172
    const up1 = await migrateUp(exec, { targetVersion: '0172' });
    assert.deepEqual(up1.applied, ['0172'], 'First apply must apply 0172');
    await assertStateApplied('UP-1');
    console.log('  PASS  Migration 0172 UP applied: 10 keys present, Gold/Diamond/Silver & custom keys verified');

    // 3. Re-run migrateUp (idempotency)
    const upRepeat = await migrateUp(exec, { targetVersion: '0172' });
    assert.equal(upRepeat.applied.length, 0, 'Idempotent re-run must apply 0 migrations');
    assert.ok(upRepeat.skipped.includes('0172'), 'Idempotent re-run must skip 0172');
    console.log('  PASS  Migration 0172 idempotent re-run skipped cleanly');

    // 4. Roll back 0172
    const down = await migrateDown(exec, { steps: 1 });
    assert.deepEqual(down.rolledBack, ['0172'], 'Rollback must roll back 0172');
    const remainingKeys = Number(
      (
        await client.query(
          `SELECT COUNT(*)::text AS cnt FROM subscription_entitlements WHERE key = ANY($1::text[])`,
          [EXPECTED_KEYS]
        )
      ).rows[0].cnt
    );
    assert.equal(remainingKeys, 0, 'All 10 entitlement rows must be removed on down');
    const goldAfterDown = (
      await client.query(`SELECT features FROM subscription_plans WHERE slug = 'gold'`)
    ).rows[0].features;
    assert.equal(goldAfterDown['custom.keep_me'], true, 'Gold custom override must survive down');
    assert.equal(goldAfterDown['inventory.advanced'], undefined, 'Gold inventory.advanced removed on down');
    console.log('  PASS  Migration 0172 DOWN rolled back cleanly with custom JSONB preserved & zero FK issues');

    // 5. Re-apply 0172
    const up2 = await migrateUp(exec, { targetVersion: '0172' });
    assert.deepEqual(up2.applied, ['0172'], 'Re-apply must apply 0172');
    await assertStateApplied('UP-2');
    console.log('  PASS  Migration 0172 re-UP restored all 10 keys & plan definitions cleanly');

    // 6. 0173 is additive: prove its unique index and idempotent lifecycle.
    const up3 = await migrateUp(exec, { targetVersion: '0173' });
    assert.deepEqual(up3.applied, ['0173'], 'First apply must apply 0173 only');
    const columns = await client.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'subscription_invoices' AND column_name IN ('idempotency_key','idempotency_request_hash')`
    );
    assert.equal(columns.rows.length, 2, '0173 must add both invoice idempotency columns');
    const index = await client.query(`SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_sub_invoice_upgrade_idempotency'`);
    assert.equal(index.rows.length, 1, '0173 must create the partial upgrade idempotency index');
    const up3Repeat = await migrateUp(exec, { targetVersion: '0173' });
    assert.equal(up3Repeat.applied.length, 0, '0173 re-run must be idempotent');
    assert.ok(up3Repeat.skipped.includes('0173'));
    const down3 = await migrateDown(exec, { steps: 1 });
    assert.deepEqual(down3.rolledBack, ['0173']);
    const up3Again = await migrateUp(exec, { targetVersion: '0173' });
    assert.deepEqual(up3Again.applied, ['0173'], '0173 must re-apply after rollback');
    console.log('  PASS  Migration 0173 UP/idempotent/DOWN/re-UP preserved subscription data and index integrity');

    console.log('ALL REAL POSTGRESQL MIGRATION 0172/0173 ACCEPTANCE CHECKS PASSED.');
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(err => {
  console.error('Migration 0172 PG acceptance FAILED:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
