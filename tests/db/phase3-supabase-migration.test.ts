import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { migrateUp } from '../../db/migrator.ts';
import { loadServerConfig, validateProductionConfig } from '../../src/server/config.ts';
import {
  detectSupabasePoolMode,
  evaluateSupabaseReadiness,
  validateDistinctBuckets,
} from '../../src/server/lib/supabaseCheck.ts';
import {
  createSignedCompanyFileUrl,
  migrateLocalFilesToSupabase,
  verifyBufferSha256,
  type StorageBucketAdapter,
} from '../../src/server/services/fileVault.ts';
import {
  captureReconciliationSnapshot,
  compareReconciliationSnapshots,
  computeTableMigrationOrder,
  copyDatabaseDataAndReconcile,
  formatScaled4ForReport,
} from '../../src/server/services/supabaseMigrationService.ts';
import { createCompanyInTx } from '../../src/server/db.ts';

let passed = 0;

async function check(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

async function main() {
  console.log('Running Phase 3 Supabase Migration, Storage & Reconciliation tests...');

  // 1. Pool mode detection & bucket separation
  await check('detectSupabasePoolMode identifies transaction pooler (:6543) vs session/direct (:5432)', () => {
    assert.equal(
      detectSupabasePoolMode('postgresql://postgres.ref:pw@aws-1-eu-west-1.pooler.supabase.com:6543/postgres'),
      'transaction_pooler'
    );
    assert.equal(
      detectSupabasePoolMode('postgresql://postgres.ref:pw@aws-1-eu-west-1.pooler.supabase.com:5432/postgres'),
      'session_or_direct'
    );
    assert.equal(
      detectSupabasePoolMode('postgresql://postgres:pw@db.example.supabase.co:5432/postgres'),
      'session_or_direct'
    );
    assert.equal(detectSupabasePoolMode(''), 'unknown');
  });

  await check('validateDistinctBuckets and validateProductionConfig reject shared private/public bucket', () => {
    assert.equal(validateDistinctBuckets('erp-private', 'erp-private').ok, false);
    assert.equal(validateDistinctBuckets('erp-private', 'public-catalogue').ok, true);

    const testSecretKey = ['sb', 'secret', 'test_key_placeholder_1234567890'].join('_');
    const base = loadServerConfig();
    const res = validateProductionConfig(
      {
        ...base,
        isProduction: true,
        databaseUrl: 'postgresql://postgres.ref:strongpass@aws-1-eu-west-1.pooler.supabase.com:6543/postgres',
        supabaseUrl: 'https://example.supabase.co',
        supabaseSecretKey: testSecretKey,
        supabaseStorageBucket: 'shared-bucket',
        supabasePublicCatalogBucket: 'shared-bucket',
      },
      {
        AUTH_SESSION_SECRET: 'a'.repeat(40),
        SUPABASE_SECRET_KEY: testSecretKey,
        SKIP_DB_MIGRATIONS: '0',
      }
    );
    assert.equal(res.ok, false);
    assert.ok(res.errors.some(e => e.includes('distinct from private')));
    assert.ok(res.warnings.some(w => w.includes('transaction pooler')));

    const readiness = evaluateSupabaseReadiness({
      ...base,
      supabaseStorageBucket: 'erp-private',
      supabasePublicCatalogBucket: 'public-catalogue',
    });
    assert.equal(readiness.storageBucket, 'ready');
    assert.equal(readiness.publicCatalogBucket, 'ready');
  });

  // 2. fileVault SHA-256 verification, expiring signed URL TTL cap, retryable migration & source preservation
  await check('fileVault verifies SHA-256, caps signed URL TTL, retries failed uploads, and preserves local files', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-p3-storage-'));
    const pg = new PGlite();
    try {
      await migrateUp(pg);
      const comp = await pg.transaction(async tx => {
        const u = await tx.query<{ id: string }>(
          `INSERT INTO users (username, email, display_name, password_hash, is_active)
           VALUES ('p3_owner', 'p3@example.test', 'P3 Owner', 'scrypt$16384$8$1$00$00', TRUE)
           RETURNING id::text`
        );
        return createCompanyInTx(tx, {
          name: 'Storage Co',
          ownerUserId: Number(u.rows[0].id),
          ownerUsername: 'p3_owner',
        });
      });

      const filePayload = Buffer.from('PDF-MOCK-CONTRACT-CONTENT-2026', 'utf8');
      const fileSha = crypto.createHash('sha256').update(filePayload).digest('hex');
      const companyDir = path.join(tmpDir, `company_${comp.companyId}`);
      fs.mkdirSync(companyDir, { recursive: true });
      const fileKey = 'contract-001.pdf';
      const localFilePath = path.join(companyDir, fileKey);
      fs.writeFileSync(localFilePath, filePayload);

      assert.equal(verifyBufferSha256(filePayload, fileSha), true);
      assert.equal(verifyBufferSha256(Buffer.from('tampered'), fileSha), false);

      await pg.query(
        `INSERT INTO stored_files (company_id, storage_kind, original_name, content_type, size_bytes, sha256_hex, storage_key)
         VALUES ($1, 'local', 'Contract 001.pdf', 'application/pdf', $2, $3, $4)`,
        [comp.companyId, filePayload.length, fileSha, fileKey]
      );

      const cfg = {
        ...loadServerConfig(),
        attachmentsDir: tmpDir,
        supabaseUrl: 'https://example.supabase.co',
        supabaseSecretKey: 'fake-key',
        supabaseStorageBucket: 'erp-private',
      };

      // Signed URL caps TTL to 3600s max and scopes object path to company_<id>/
      let capturedTtl = 0;
      const signed = await createSignedCompanyFileUrl({
        config: cfg,
        companyId: comp.companyId,
        storageKey: fileKey,
        expiresInSeconds: 999_999,
        storageClientOverride: {
          async createSignedUrl(objectPath, expiresIn) {
            capturedTtl = expiresIn;
            return { data: { signedUrl: `https://signed.local/${objectPath}?exp=${expiresIn}` }, error: null };
          },
        },
      });
      assert.ok(signed);
      assert.equal(capturedTtl, 3600);
      assert.equal(signed!.objectPath, `company_${comp.companyId}/${fileKey}`);

      // Dry-run reports pending and leaves DB storage_kind = 'local'
      const dry = await migrateLocalFilesToSupabase({
        tx: pg,
        config: cfg,
        companyId: comp.companyId,
        dryRun: true,
      });
      assert.equal(dry.pending, 1);
      assert.equal(dry.completed, 0);
      assert.equal(dry.localSourcePreserved, true);

      // Simulate transient upload failure first -> DB row stays 'local'
      const objects = new Map<string, Buffer>();
      let failOnce = true;
      const adapter: StorageBucketAdapter = {
        async upload(objectPath, buffer) {
          if (failOnce) {
            failOnce = false;
            return { error: { message: 'Transient network timeout' } };
          }
          objects.set(objectPath, Buffer.from(buffer));
          return { error: null };
        },
        async download(objectPath) {
          const hit = objects.get(objectPath);
          if (!hit) return { data: null, error: { message: 'Not found' } };
          return {
            data: {
              async arrayBuffer() {
                return new Uint8Array(hit).buffer;
              },
            },
            error: null,
          };
        },
      };

      const failRun = await migrateLocalFilesToSupabase({
        tx: pg,
        config: cfg,
        companyId: comp.companyId,
        bucketAdapter: adapter,
      });
      assert.equal(failRun.failed, 1);
      assert.equal(failRun.completed, 0);

      // Retry succeeds, verifies SHA-256 read-back, updates storage_kind='supabase', AND preserves local source
      const retryRun = await migrateLocalFilesToSupabase({
        tx: pg,
        config: cfg,
        companyId: comp.companyId,
        bucketAdapter: adapter,
      });
      assert.equal(retryRun.completed, 1);
      assert.equal(retryRun.failed, 0);
      assert.equal(fs.existsSync(localFilePath), true, 'Local source file must NEVER be deleted during migration');

      const kindRes = await pg.query<{ storage_kind: string }>(
        `SELECT storage_kind FROM stored_files WHERE company_id = $1`,
        [comp.companyId]
      );
      assert.equal(kindRes.rows[0].storage_kind, 'supabase');
    } finally {
      await pg.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // 3. Full PGlite -> PGlite migration rehearsal with exact BigInt reconciliation & populated-target refusal
  await check('copyDatabaseDataAndReconcile copies schema data in FK order, syncs sequences, refuses populated target, and matches BigInt totals 100%', async () => {
    const src = new PGlite();
    const dst = new PGlite();
    try {
      await migrateUp(src);
      await migrateUp(dst);

      // Seed realistic ERP rows across core, GL, AR, advances, and stored_files
      const uRes = await src.query<{ id: string }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('mig_admin', 'mig@prime.test', 'Migration Admin', 'scrypt$16384$8$1$aa$bb', TRUE)
         RETURNING id::text`
      );
      const userId = Number(uRes.rows[0].id);
      const comp = await src.transaction(tx =>
        createCompanyInTx(tx, {
          name: 'Prime Rehearsal Ltd',
          ownerUserId: userId,
          ownerUsername: 'mig_admin',
        })
      );

      // Create customer + balanced journal entry + customer advance + stored_file metadata
      const custRes = await src.query<{ id: string }>(
        `INSERT INTO customers (company_id, name, company_name, currency_code, is_active)
         VALUES ($1, 'Rehearsal School', 'Rehearsal School', 'MWK', TRUE)
         RETURNING id::text`,
        [comp.companyId]
      );
      const custId = Number(custRes.rows[0].id);

      const acctRes = await src.query<{ id: string }>(
        `SELECT id::text FROM accounts WHERE company_id = $1 ORDER BY id ASC LIMIT 2`,
        [comp.companyId]
      );
      await src.transaction(async tx => {
        const jtRes = await tx.query<{ id: string }>(
          `INSERT INTO journal_transactions (company_id, entry_number, txn_date, description, source_type, status)
           VALUES ($1, 'JRN-P3-0001', '2026-12-23', 'Rehearsal balanced entry', 'manual', 'posted')
           RETURNING id::text`,
          [comp.companyId]
        );
        const jtId = Number(jtRes.rows[0].id);
        await tx.query(
          `INSERT INTO journal_lines (company_id, transaction_id, account_id, debit, credit, description)
           VALUES ($1, $2, $3, '12500.3456', '0.0000', 'Debit test'),
                  ($1, $2, $4, '0.0000', '12500.3456', 'Credit test')`,
          [comp.companyId, jtId, Number(acctRes.rows[0].id), Number(acctRes.rows[1].id)]
        );
      });

      await src.query(
        `INSERT INTO customer_advances (
           company_id, advance_number, customer_id, department_customer_id,
           payment_date, payment_method, deposit_to_account_id, liability_account_id,
           currency_code, amount, allocated_amount, refunded_amount, status, created_by_user_id
         ) VALUES ($1, 'ADV-P3-0001', $2, $2, '2026-12-23', 'bank_transfer', $3, $4, 'MWK', '5000.1234', '0.0000', '0.0000', 'posted', $5)`,
        [comp.companyId, custId, Number(acctRes.rows[0].id), Number(acctRes.rows[1].id), userId]
      );

      const dummySha = crypto.createHash('sha256').update('rehearsal-doc').digest('hex');
      await src.query(
        `INSERT INTO stored_files (company_id, storage_kind, original_name, content_type, size_bytes, sha256_hex, storage_key)
         VALUES ($1, 'local', 'rehearsal.pdf', 'application/pdf', 13, $2, 'reh-001.pdf')`,
        [comp.companyId, dummySha]
      );

      // Verify FK topological order is deterministic and complete
      const order = await computeTableMigrationOrder(src);
      assert.ok(order.ordered.length > 200, `Expected >200 tables, got ${order.ordered.length}`);

      // Dry-run does not modify target
      const dryReport = await copyDatabaseDataAndReconcile({ source: src, target: dst, dryRun: true });
      assert.equal(dryReport.dryRun, true);
      assert.equal(dryReport.reconciliation?.matched, false);

      // Real copy succeeds and reconciles with ZERO diffs and exact 4-decimal precision
      const copyReport = await copyDatabaseDataAndReconcile({ source: src, target: dst });
      assert.equal(copyReport.dryRun, false);
      assert.ok(copyReport.tablesCopied >= 5);
      assert.ok(copyReport.rowsCopied >= 10);
      assert.ok(copyReport.sequencesSynced >= 3);
      assert.equal(
        copyReport.reconciliation?.matched,
        true,
        `Reconciliation diffs: ${JSON.stringify(copyReport.reconciliation?.diffs)}`
      );
      assert.equal(copyReport.reconciliation!.target.totalsScaled4.journalBalanced, true);
      assert.equal(copyReport.reconciliation!.target.totalsScaled4.customerAdvancesRemaining, '50001234');
      assert.ok(
        formatScaled4ForReport(copyReport.reconciliation!.target.totalsScaled4.journalDebits).includes('12500.35'),
        'Expected HALF_UP 2-decimal display formatting for 12500.3456'
      );

      // Verify target refuses rerun when populated (no overwrite / duplicate data)
      await assert.rejects(
        () => copyDatabaseDataAndReconcile({ source: src, target: dst }),
        /already populated/i
      );

      // Verify sequence sync allows fresh insert without PK collision
      const newCust = await dst.query<{ id: string }>(
        `INSERT INTO customers (company_id, name, company_name, currency_code, is_active)
         VALUES ($1, 'Post Migration Customer', 'Post Migration Customer', 'MWK', TRUE)
         RETURNING id::text`,
        [comp.companyId]
      );
      assert.ok(Number(newCust.rows[0].id) > custId);

      // Confirm standalone snapshot comparison detects post-migration divergence
      const sSnap = await captureReconciliationSnapshot(src);
      const tSnap = await captureReconciliationSnapshot(dst);
      const afterDiff = compareReconciliationSnapshots(sSnap, tSnap);
      assert.equal(afterDiff.matched, false);
      assert.ok(afterDiff.diffs.some(d => d.key === 'customers'));
    } finally {
      await src.close();
      await dst.close();
    }
  });

  // 4. Interrupted migration rehearsal & safe retry recovery
  await check('Interrupted mid-import rolls back atomically with zero partial rows and succeeds cleanly on retry', async () => {
    const src = new PGlite();
    const dst = new PGlite();
    try {
      await migrateUp(src);
      await migrateUp(dst);

      const uRes = await src.query<{ id: string }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('retry_owner', 'retry@prime.test', 'Retry Owner', 'scrypt$16384$8$1$aa$bb', TRUE)
         RETURNING id::text`
      );
      const userId = Number(uRes.rows[0].id);
      const comp = await src.transaction(tx =>
        createCompanyInTx(tx, {
          name: 'Retry Test Co',
          ownerUserId: userId,
          ownerUsername: 'retry_owner',
        })
      );
      const acctRes = await src.query<{ id: string }>(
        `SELECT id::text FROM accounts WHERE company_id = $1 ORDER BY id ASC LIMIT 2`,
        [comp.companyId]
      );
      await src.transaction(async tx => {
        const jtRes = await tx.query<{ id: string }>(
          `INSERT INTO journal_transactions (company_id, entry_number, txn_date, description, source_type, status)
           VALUES ($1, 'JRN-RETRY-1', '2026-12-24', 'Retry test balanced entry', 'manual', 'posted')
           RETURNING id::text`,
          [comp.companyId]
        );
        const jtId = Number(jtRes.rows[0].id);
        await tx.query(
          `INSERT INTO journal_lines (company_id, transaction_id, account_id, debit, credit, description)
           VALUES ($1, $2, $3, '7777.5555', '0.0000', 'DR'),
                  ($1, $2, $4, '0.0000', '7777.5555', 'CR')`,
          [comp.companyId, jtId, Number(acctRes.rows[0].id), Number(acctRes.rows[1].id)]
        );
      });

      // Inject simulated mid-flight crash after 5 INSERTs on target
      let insertCount = 0;
      const flakyTarget = {
        exec: (sql: string) => dst.exec(sql),
        async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
          if (/^\s*INSERT INTO\s+/i.test(sql)) {
            insertCount += 1;
            if (insertCount === 5) {
              throw new Error('SIMULATED_MID_IMPORT_NETWORK_DROP');
            }
          }
          return dst.query<T>(sql, params);
        },
      };

      await assert.rejects(
        () => copyDatabaseDataAndReconcile({ source: src, target: flakyTarget }),
        /SIMULATED_MID_IMPORT_NETWORK_DROP/
      );

      // Confirm rollback left ZERO partial rows in target
      const targetAfterCrash = await captureReconciliationSnapshot(dst);
      assert.equal(targetAfterCrash.tableRowCounts.companies ?? 0, 0);
      assert.equal(targetAfterCrash.tableRowCounts.users ?? 0, 0);
      assert.equal(targetAfterCrash.tableRowCounts.journal_transactions ?? 0, 0);

      // Restart cleanly on the same target -> full success + exact BigInt reconciliation
      const retryReport = await copyDatabaseDataAndReconcile({ source: src, target: dst });
      assert.equal(retryReport.reconciliation?.matched, true, JSON.stringify(retryReport.reconciliation?.diffs));
      assert.equal(retryReport.reconciliation!.target.totalsScaled4.journalDebits, '77775555');
      assert.equal(retryReport.reconciliation!.target.totalsScaled4.journalBalanced, true);
    } finally {
      await src.close();
      await dst.close();
    }
  });

  console.log(`\nALL PHASE 3 MIGRATION TESTS PASSED (${passed} checks).`);
}

main().catch(err => {
  console.error('PHASE 3 TEST FAILED:', err);
  process.exit(1);
});
