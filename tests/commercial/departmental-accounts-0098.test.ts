import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';

/**
 * Migration 0098 — departmental customer accounts.
 *
 * Verifies schema objects, relationship-integrity trigger, protected-column
 * privileges and the capability/access foundation. Role/RLS/concurrency
 * behaviour that requires a hosted PostgreSQL is reported as unverified here
 * (PGlite in-memory is used for source-level verification).
 */

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  [FAIL] ${name} — ${err?.message || err}`);
  }
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-0098-'));
  const baseCfg = loadServerConfig();
  const db = await createServerDatabase(
    { ...baseCfg, nodeEnv: 'test', isProduction: false, attachmentsDir: tmpDir },
    { inMemory: true, seedDemo: false }
  );

  // Minimal company + user + membership.
  let companyId = 0;
  let userId = 0;
  await db.withSystemDb(async tx => {
    const c = await tx.query<{ id: number }>(
      `INSERT INTO companies (slug, name, legal_name) VALUES ('acme', 'Acme', 'Acme Ltd') RETURNING id`
    );
    companyId = Number(c.rows[0].id);
    const u = await tx.query<{ id: number }>(
      `INSERT INTO users (username, email, display_name, password_hash)
       VALUES ('admin', 'admin@acme.test', 'Admin', 'x') RETURNING id`
    );
    userId = Number(u.rows[0].id);
    await tx.query(
      `INSERT INTO company_memberships (company_id, user_id, role) VALUES ($1, $2, 'Administrator')`,
      [companyId, userId]
    );
  });

  await test('0098 columns exist', async () => {
    const r = await db.withSystemDb(tx =>
      tx.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema='public' AND table_name='customers'
            AND column_name IN ('account_role','school_parent_customer_id','department_code')`
      )
    );
    assert.equal(r.rows.length, 3);
  });

  await test('roles and foundation tables exist', async () => {
    const roles = await db.withSystemDb(tx =>
      tx.query<{ rolname: string }>(
        `SELECT rolname FROM pg_roles WHERE rolname IN ('pms_definer_role','pms_issuer_role','pms_app_role')`
      )
    );
    assert.ok(roles.rows.length >= 2, 'definer/issuer roles present');
    const tabs = await db.withSystemDb(tx =>
      tx.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema='public' AND table_name IN ('priv_capabilities','customer_access')`
      )
    );
    assert.equal(tabs.rows.length, 2);
  });

  await test('protected columns not updatable by pms_app_role', async () => {
    let errMsg = '';
    try {
      await db.withCompanyDb(companyId, async tx => {
        await tx.query(`UPDATE customers SET account_role = 'parent_school' WHERE company_id = $1`, [companyId]);
      }, userId);
    } catch (e: any) {
      errMsg = e?.message || String(e);
    }
    assert.match(errMsg, /permission denied|denied/i, `expected privilege error, got: ${errMsg}`);
  });

  await test('ordinary customer insert/update still works', async () => {
    let cid = 0;
    await db.withCompanyDb(companyId, async tx => {
      const r = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, customer_type, name, company_name)
         VALUES ($1, 'individual', 'Walk In', 'Walk In') RETURNING id`,
        [companyId]
      );
      cid = Number(r.rows[0].id);
      await tx.query(`UPDATE customers SET email = $3 WHERE company_id = $1 AND id = $2`, [companyId, cid, 'w@x.test']);
    }, userId);
    assert.ok(cid > 0);
  });

  await test('department requires a parent_school (trigger)', async () => {
    let errMsg = '';
    try {
      await db.withCompanyDb(companyId, async tx => {
        await tx.query(
          `INSERT INTO customers (company_id, customer_type, name, company_name, account_role, department_code)
           VALUES ($1, 'school', 'Dept X', 'Dept X', 'department', 'PRIMARY')`,
          [companyId]
        );
      }, userId);
    } catch (e: any) {
      errMsg = e?.message || String(e);
    }
    assert.match(errMsg, /DEPARTMENT_REQUIRES_PARENT/i, `got: ${errMsg}`);
  });

  await test('valid parent_school + department accepted; code normalized', async () => {
    let parentId = 0;
    let deptId = 0;
    await db.withCompanyDb(companyId, async tx => {
      const p = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, customer_type, name, company_name, account_role)
         VALUES ($1, 'school', 'ABC School', 'ABC School', 'parent_school') RETURNING id`,
        [companyId]
      );
      parentId = Number(p.rows[0].id);
      const d = await tx.query<{ id: number; department_code: string }>(
        `INSERT INTO customers (company_id, customer_type, name, company_name, account_role, school_parent_customer_id, department_code)
         VALUES ($1, 'school', 'Primary', 'Primary', 'department', $2, ' primary ') RETURNING id, department_code`,
        [companyId, parentId]
      );
      deptId = Number(d.rows[0].id);
      assert.equal(d.rows[0].department_code, 'PRIMARY');
    }, userId);
    assert.ok(deptId > 0 && parentId > 0);
  });

  await test('duplicate normalized department code rejected', async () => {
    let parentId = 0;
    await db.withCompanyDb(companyId, async tx => {
      const p = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, customer_type, name, company_name, account_role)
         VALUES ($1, 'school', 'Dup School', 'Dup School', 'parent_school') RETURNING id`,
        [companyId]
      );
      parentId = Number(p.rows[0].id);
      await tx.query(
        `INSERT INTO customers (company_id, customer_type, name, company_name, account_role, school_parent_customer_id, department_code)
         VALUES ($1, 'school', 'P', 'P', 'department', $2, 'PRIMARY')`,
        [companyId, parentId]
      );
    }, userId);
    let err = '';
    try {
      await db.withCompanyDb(companyId, async tx => {
        await tx.query(
          `INSERT INTO customers (company_id, customer_type, name, company_name, account_role, school_parent_customer_id, department_code)
           VALUES ($1, 'school', 'P2', 'P2', 'department', $2, 'primary')`,
          [companyId, parentId]
        );
      }, userId);
    } catch (e: any) {
      err = e?.message || String(e);
    }
    assert.match(err, /duplicate|unique/i, `got: ${err}`);
    assert.ok(parentId > 0);
  });

  console.log(`\n0098 departmental accounts: ${passed} passed, ${failed} failed`);
  await db.close();
  if (failed > 0) process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});