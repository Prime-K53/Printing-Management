import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import { generateCustomerStatement, getCustomerAgingBuckets } from '../../src/server/services/salesService.ts';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  [PASS] ${name}`); }
  catch (e: any) { failed++; console.error(`  [FAIL] ${name} — ${e?.message || e}`); }
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-aging-'));
  const baseCfg = loadServerConfig();
  const db = await createServerDatabase(
    { ...baseCfg, nodeEnv: 'test', isProduction: false, attachmentsDir: tmpDir },
    { inMemory: true, seedDemo: false }
  );
  let companyId = 0;
  let userId = 0;
  await db.withSystemDb(async tx => {
    const c = await tx.query<{ id: number }>(`INSERT INTO companies (slug,name,legal_name) VALUES ('ag','AG','AG') RETURNING id`);
    companyId = Number(c.rows[0].id);
    const u = await tx.query<{ id: number }>(`INSERT INTO users (username,email,display_name,password_hash) VALUES ('a','a@x','A','x') RETURNING id`);
    userId = Number(u.rows[0].id);
    await tx.query(`INSERT INTO company_memberships (company_id,user_id,role) VALUES ($1,$2,'Administrator')`, [companyId, userId]);
    const ba = await tx.query<{ id: number }>(`INSERT INTO accounts (company_id,code,name,account_type,normal_balance) VALUES ($1,'1010','Bank','Bank','debit') RETURNING id`, [companyId]);
    const cust = await tx.query<{ id: number }>(`INSERT INTO customers (company_id,customer_type,name,company_name) VALUES ($1,'individual','C','C') RETURNING id`, [companyId]);
    const cid = Number(cust.rows[0].id);
    const rows = [
      ['INV-CUR','2026-11-01','2026-11-20',100],
      ['INV-30','2026-10-20','2026-10-20',200],
      ['INV-60','2026-09-20','2026-09-20',300],
      ['INV-90','2026-08-20','2026-08-20',400],
      ['INV-OLD','2026-06-01','2026-06-01',500],
    ] as const;
    for (const [num, d, due, amt] of rows) {
      await tx.query(
        `INSERT INTO invoices (company_id, invoice_number, customer_id, invoice_date, due_date, status, is_sales_receipt, subtotal, tax_rate, tax_amount, total, amount_paid, balance_due, currency_code, exchange_rate, foreign_total, foreign_balance_due)
         VALUES ($1,$2,$3,$4::DATE,$5::DATE,'partial',FALSE,$6,0,0,$6,0,$6,'MWK',1,$6,$6)`,
        [companyId, num, cid, d, due, amt]
      );
    }
    await tx.query(
      `INSERT INTO payments (company_id, payment_number, customer_id, payment_date, amount, payment_method, deposit_to_account_id, currency_code, exchange_rate, foreign_amount)
       VALUES ($1,'PMT',  $2,'2026-10-01',50,'Cash',$3,'MWK',1,50)`,
      [companyId, cid, Number(ba.rows[0].id)]
    );
  });
  const actor = { userId, username: 'a', role: 'Administrator' as const };

  let cid = 0;
  await db.withSystemDb(async tx => {
    const r = await tx.query<{ id: number }>(`SELECT id FROM customers WHERE company_id=$1 LIMIT 1`, [companyId]);
    cid = Number(r.rows[0].id);
  });

  await test('aging buckets correct with as-of', async () => {
    const a = await db.withCompanyDb(companyId, tx => getCustomerAgingBuckets(tx, companyId, cid, '2026-11-14'), userId);
    assert.equal(a.buckets.current4, 100n * 10000n); // unapplied applied to oldest invoice
    assert.equal(a.buckets.d1_30_4, 200n * 10000n);
    assert.equal(a.buckets.d31_60_4, 300n * 10000n);
    assert.equal(a.buckets.d61_90_4, 400n * 10000n);
    assert.equal(a.buckets.d90plus4, 450n * 10000n);
    assert.equal(a.total4, 1450n * 10000n);
    assert.equal(a.lines.length, 5);
  });

  await test('statement period opening/closing', async () => {
    const s: any = await db.withCompanyDb(companyId, tx => generateCustomerStatement(tx, companyId, actor, { customerId: cid, periodStart: '2026-10-01', periodEnd: '2026-10-31' }), userId);
    assert.equal(s.openingBalance, 1200); // Jun+Aug+Sep
    assert.equal(s.closingBalance, 1350); // + Oct 200 − 50 payment
  });

  console.log(`\nStatement/aging: ${passed} passed, ${failed} failed`);
  await db.close();
  if (failed > 0) process.exit(1);
}
main().catch(e => { console.error(e); process.exit(1); });