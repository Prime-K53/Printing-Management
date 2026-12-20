import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import * as center from '../../src/server/services/customerCenterService.ts';
import { applyUnappliedPaymentToInvoice } from '../../src/server/services/salesService.ts';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (e: any) {
    failed++;
    console.error(`  [FAIL] ${name} — ${e?.message || e}`);
  }
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-stage3-'));
  const baseCfg = loadServerConfig();
  const db = await createServerDatabase(
    { ...baseCfg, nodeEnv: 'test', isProduction: false, attachmentsDir: tmpDir },
    { inMemory: true, seedDemo: false }
  );

  let companyId = 0;
  let userId = 0;
  await db.withSystemDb(async tx => {
    const c = await tx.query<{ id: number }>(
      `INSERT INTO companies (slug, name, legal_name) VALUES ('stage3', 'Stage3', 'Stage3 Ltd') RETURNING id`
    );
    companyId = Number(c.rows[0].id);
    const u = await tx.query<{ id: number }>(
      `INSERT INTO users (username, email, display_name, password_hash) VALUES ('s3admin','s3@x.test','S3','x') RETURNING id`
    );
    userId = Number(u.rows[0].id);
    await tx.query(`INSERT INTO company_memberships (company_id, user_id, role) VALUES ($1,$2,'Administrator')`, [companyId, userId]);
  });
  const actor = { userId, username: 's3admin', role: 'Administrator' as const };

  let parentId = 0;
  let aId = 0;
  let bId = 0;
  let bankAcctId = 0;
  let invBId = 0;

  let districtId = 0;
  let zoneId = 0;

  await test('create parent school + two departments', async () => {
    await db.withCompanyDb(companyId, async tx => {
      const dist = await tx.query<{ id: number }>(
        `INSERT INTO school_districts (company_id, code, name, region)
         VALUES ($1, 'DC01', 'Consolidation District', 'Central') RETURNING id`,
        [companyId]
      );
      districtId = Number(dist.rows[0].id);
      const zn = await tx.query<{ id: number }>(
        `INSERT INTO school_zones (company_id, district_id, code, name)
         VALUES ($1, $2, 'ZC01', 'Consolidation Zone') RETURNING id`,
        [companyId, districtId]
      );
      zoneId = Number(zn.rows[0].id);
      const ba = await tx.query<{ id: number }>(
        `INSERT INTO accounts (company_id, code, name, account_type, normal_balance)
         VALUES ($1,'1010','Bank','Bank','debit') RETURNING id`,
        [companyId]
      );
      bankAcctId = Number(ba.rows[0].id);
      const p = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, customer_type, name, company_name, account_role, district_id, zone_id)
         VALUES ($1,'school','Green Hill','Green Hill','parent_school',$2,$3) RETURNING id`,
        [companyId, districtId, zoneId]
      );
      parentId = Number(p.rows[0].id);
      const a = await center.createDepartment(tx, companyId, actor, parentId, { name: 'Primary', departmentCode: 'primary' });
      const b = await center.createDepartment(tx, companyId, actor, parentId, { name: 'Secondary', departmentCode: 'SECONDARY' });
      aId = a.id;
      bId = b.id;
    }, userId);
    assert.ok(parentId > 0 && aId > 0 && bId > 0);
  });

  await test('department isolation: separate invoices and balances', async () => {
    await db.withCompanyDb(companyId, async tx => {
      await tx.query(
        `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, status,
           is_sales_receipt, subtotal, tax_rate, tax_amount, total, amount_paid, balance_due,
           currency_code, exchange_rate, foreign_total, foreign_balance_due)
         VALUES ($1,'INV-A',$2,'2026-10-01','2026-10-10','partial',FALSE,1000,0,0,1000,0,1000,'MWK',1,1000,1000)`,
        [companyId, aId]
      );
      const rb = await tx.query<{ id: number }>(
        `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, status,
           is_sales_receipt, subtotal, tax_rate, tax_amount, total, amount_paid, balance_due,
           currency_code, exchange_rate, foreign_total, foreign_balance_due)
         VALUES ($1,'INV-B',$2,'2026-10-01','2026-10-10','partial',FALSE,500,0,0,500,0,500,'MWK',1,500,500) RETURNING id`,
        [companyId, bId]
      );
      invBId = Number(rb.rows[0].id);
      await tx.query(`UPDATE customers SET balance = 1000 WHERE company_id = $1 AND id = $2`, [companyId, aId]);
      await tx.query(`UPDATE customers SET balance = 500 WHERE company_id = $1 AND id = $2`, [companyId, bId]);
    }, userId);

    const deps = await db.withCompanyDb(companyId, tx => center.listDepartments(tx, companyId, parentId), userId);
    const a = deps.find(d => d.id === aId)!;
    const b = deps.find(d => d.id === bId)!;
    assert.equal(a.balanceDue, '1000.0000');
    assert.equal(b.balanceDue, '500.0000');
    assert.notEqual(a.balanceDue, b.balanceDue);
  });

  await test('consolidated totals per currency (no cross-currency addition)', async () => {
    const cons = await db.withCompanyDb(companyId, tx => center.getSchoolConsolidated(tx, companyId, parentId, '2026-11-14'), userId);
    assert.equal(cons.totalsBase.balanceDue, '1500.0000');
    const mwk = cons.byCurrency.find(c => c.currencyCode === 'MWK');
    assert.equal(mwk?.invoiceBalanceForeign, '1500.0000');
    assert.equal(cons.departments.length, 2);
  });

  await test('cross-department allocation rejected', async () => {
    let err = '';
    try {
      await db.withCompanyDb(companyId, async tx => {
        const pmt = await tx.query<{ id: number }>(
          `INSERT INTO payments (company_id, payment_number, customer_id, payment_date, amount, payment_method, deposit_to_account_id, currency_code, exchange_rate, foreign_amount)
           VALUES ($1,'PMT-A',$2,'2026-10-05',1000,'Cash',$3,'MWK',1,1000) RETURNING id`,
          [companyId, aId, bankAcctId]
        );
        await applyUnappliedPaymentToInvoice(tx, companyId, actor, Number(pmt.rows[0].id), { invoiceId: invBId, amount: 100 });
      }, userId);
    } catch (e: any) {
      err = e?.message || String(e);
    }
    assert.match(err, /different customer|CUSTOMER_MISMATCH/i, `got: ${err}`);
  });

  await test('standalone customer unaffected', async () => {
    let sid = 0;
    await db.withCompanyDb(companyId, async tx => {
      const r = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, customer_type, name, company_name) VALUES ($1,'individual','Solo','Solo') RETURNING id`,
        [companyId]
      );
      sid = Number(r.rows[0].id);
    }, userId);
    const all = await db.withCompanyDb(companyId, tx => center.listDepartments(tx, companyId, sid), userId);
    assert.equal(all.length, 0);
  });

  await test('consolidated statement has ownership + opening/closing', async () => {
    const stmt = await db.withCompanyDb(companyId, tx =>
      center.getSchoolConsolidatedStatement(tx, companyId, actor, parentId, '2026-10-01', '2026-10-31'), userId);
    assert.equal(stmt.accounts.length, 3);
    const a = stmt.accounts.find((x: any) => x.customerId === aId)!;
    const b = stmt.accounts.find((x: any) => x.customerId === bId)!;
    assert.equal(a.openingBalance, 0);
    assert.equal(a.closingBalance, 1000);
    assert.equal(b.closingBalance, 500);
    const owners = new Set(stmt.lines.map((l: any) => l.ownerCustomerId));
    assert.ok(owners.has(aId) && owners.has(bId));
    const mwk = stmt.byCurrency.find((c: any) => c.currencyCode === 'MWK');
    assert.equal(mwk?.closing, 1500);
  });

  await test('department financial access denied without grant; standalone allowed', async () => {
    let roId = 0;
    await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash) VALUES ('ro','ro@x.test','RO','x') RETURNING id`
      );
      roId = Number(u.rows[0].id);
      await tx.query(`INSERT INTO company_memberships (company_id, user_id, role) VALUES ($1,$2,'Read-Only')`, [companyId, roId]);
    });
    const ro = { userId: roId, username: 'ro', role: 'Read-Only' as const };
    let denied = '';
    try {
      await db.withCompanyDb(companyId, tx => center.checkCustomerAccess(tx, companyId, aId, 'financial', ro), roId);
    } catch (e: any) { denied = e?.message || String(e); }
    assert.match(denied, /No access|FORBIDDEN/i, `got: ${denied}`);
    // standalone is allowed for any customers:read holder
    await db.withCompanyDb(companyId, tx => center.checkCustomerAccess(tx, companyId, parentId, 'overview', ro), roId);
  });

  await test('classify standalone -> parent_school (server path)', async () => {
    let sid = 0;
    await db.withCompanyDb(companyId, async tx => {
      const r = await tx.query<{ id: number }>(
        `INSERT INTO customers (company_id, customer_type, name, company_name, district_id, zone_id) VALUES ($1,'school','New School','New School',$2,$3) RETURNING id`,
        [companyId, districtId, zoneId]
      );
      sid = Number(r.rows[0].id);
      await center.classifyCustomer(tx, companyId, actor, sid, { accountRole: 'parent_school' });
    }, userId);
    const row = await db.withSystemDb(tx =>
      tx.query<{ account_role: string }>(`SELECT account_role FROM customers WHERE id = $1`, [sid]));
    assert.equal(row.rows[0].account_role, 'parent_school');
  });

  console.log(`\nStage 3 departmental accounts: ${passed} passed, ${failed} failed`);
  await db.close();
  if (failed > 0) process.exit(1);
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});