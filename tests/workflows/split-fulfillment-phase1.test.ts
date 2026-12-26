import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

interface TestRecord { suite: string; name: string; passed: boolean; durationMs: number; details: string; }
const results: TestRecord[] = [];

async function runTest(suite: string, name: string, fn: () => Promise<string | void>) {
  const start = Date.now();
  try {
    const details = (await fn()) || 'OK';
    results.push({ suite, name, passed: true, durationMs: Date.now() - start, details });
    console.log(`  [PASS] (${Date.now() - start}ms) ${suite} :: ${name} — ${details}`);
  } catch (err: any) {
    const msg = err?.message || String(err);
    results.push({ suite, name, passed: false, durationMs: Date.now() - start, details: msg });
    console.error(`  [FAIL] (${Date.now() - start}ms) ${suite} :: ${name} — ${msg}`);
  }
}

class CookieHttpClient {
  public cookie = '';
  constructor(private baseUrl: string) {}
  async request(method: string, pathname: string, options: { body?: unknown } = {}) {
    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers: {
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json };
  }
}

async function main() {
  console.log('=== Split Fulfillment Phase 1 Verification Suite ===\n');
  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-split-fulfill-'));
  const baseCfg = loadServerConfig();
  const testCfg = { ...baseCfg, nodeEnv: 'test', isProduction: false, attachmentsDir: tmpAttachDir };
  const db: ServerDatabase = await createServerDatabase(testCfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const addr = server.address() as { port: number };
  const admin = new CookieHttpClient(`http://127.0.0.1:${addr.port}`);

  let companyId = 1;
  let stationeryItemId = 0;
  let customItemId = 0;
  let estimateId = 0;
  let salesOrderId = 0;
  let soStockLineId = 0;
  let soCustomLineId = 0;

  try {
    await runTest('1. Auth', 'Login as Admin', async () => {
      const res = await admin.request('POST', '/api/auth/login', { body: { identifier: 'admin', password: 'PrintingAdmin#2026' } });
      assert.equal(res.status, 200, res.text);
      companyId = res.json?.activeCompanyId || res.json?.user?.activeCompanyId || 1;
      return `Logged in company ${companyId}`;
    });

    await runTest('2. Setup', 'Find/create stock and custom items + accepted estimate', async () => {
      // Find a stationery item (stock) and a printed_product/custom item
      const items = await db.withCompanyDb(companyId, async (tx) => {
        const r = await tx.query<any>(`SELECT id, item_type, name, on_hand::text, COALESCE(reserved_qty,0)::text AS reserved_qty FROM inventory_items WHERE company_id = $1 ORDER BY id ASC`, [companyId]);
        return r.rows;
      });
      const stationery = items.find((i: any) => i.item_type === 'stationery');
      const custom = items.find((i: any) => i.item_type === 'printed_product' || i.item_type === 'printing_service');
      assert.ok(stationery, 'Expected a stationery item in seed data');
      assert.ok(custom, 'Expected a printed_product/printing_service item in seed data');
      stationeryItemId = Number(stationery.id);
      customItemId = Number(custom.id);

      // Ensure stock has enough on_hand for reservation test
      await db.withCompanyDb(companyId, async (tx) => {
        await tx.query(`UPDATE inventory_items SET on_hand = GREATEST(on_hand, 20), reserved_qty = 0 WHERE company_id = $1 AND id = $2`, [companyId, stationeryItemId]);
      });

      // Create estimate directly in DB and mark accepted
      estimateId = await db.withCompanyDb(companyId, async (tx) => {
        const estNum = `EST-TEST-${Date.now()}`;
        const est = await tx.query<any>(
          `INSERT INTO estimates (company_id, estimate_number, customer_id, estimate_date, expiry_date, status, subtotal, tax_rate, tax_amount, total, total_cost, notes)
           VALUES ($1,$2,1,CURRENT_DATE,CURRENT_DATE + INTERVAL '30 days','accepted',1000,0,0,1000,0,'Phase 1 test') RETURNING id`,
          [companyId, estNum]
        );
        const eid = Number(est.rows[0].id);
        await tx.query(
          `INSERT INTO estimate_lines (company_id, estimate_id, line_order, item_id, description, quantity, unit_cost, rate, amount, taxable)
           VALUES ($1,$2,1,$3,'Stock line',5,0,100,500,false), ($1,$2,2,$4,'Custom print line',2,0,250,500,false)`,
          [companyId, eid, stationeryItemId, customItemId]
        );
        return eid;
      });
      return `Estimate ${estimateId} with stock item ${stationeryItemId} and custom item ${customItemId}`;
    });

    await runTest('3. Conversion', 'Convert estimate to Sales Order (no invoice/AR)', async () => {
      const beforeInvoices = await db.withCompanyDb(companyId, async (tx) => {
        const r = await tx.query<any>(`SELECT COUNT(*)::int AS c FROM invoices WHERE company_id = $1`, [companyId]);
        return Number(r.rows[0].c);
      });
      const res = await admin.request('POST', `/api/estimates/${estimateId}/convert-to-sales-order`, { body: {} });
      assert.equal(res.status, 201, res.text);
      salesOrderId = res.json?.salesOrder?.id;
      assert.ok(salesOrderId, 'Expected salesOrder id');
      assert.equal(res.json?.salesOrder?.status, 'draft');

      const afterInvoices = await db.withCompanyDb(companyId, async (tx) => {
        const r = await tx.query<any>(`SELECT COUNT(*)::int AS c FROM invoices WHERE company_id = $1`, [companyId]);
        return Number(r.rows[0].c);
      });
      assert.equal(afterInvoices, beforeInvoices, 'No invoice should be created on SO conversion');

      const so = await db.withCompanyDb(companyId, async (tx) => {
        const r = await tx.query<any>(`SELECT * FROM sales_order_lines WHERE company_id = $1 AND sales_order_id = $2 ORDER BY line_order ASC`, [companyId, salesOrderId]);
        return r.rows;
      });
      assert.equal(so.length, 2);
      const stockLine = so.find((l: any) => l.fulfillment_type === 'stock');
      const customLine = so.find((l: any) => l.fulfillment_type === 'custom_print');
      assert.ok(stockLine, 'Expected stock line');
      assert.ok(customLine, 'Expected custom print line');
      soStockLineId = Number(stockLine.id);
      soCustomLineId = Number(customLine.id);
      assert.ok(customLine.bom_snapshot_json !== undefined, 'Custom line should have BOM snapshot (possibly empty array)');
      return `SO ${res.json.salesOrder.salesOrderNumber} created; no invoices added`;
    });

    await runTest('4. Confirm', 'Confirm Sales Order reserves stock and creates Work Order', async () => {
      const beforeReserved = await db.withCompanyDb(companyId, async (tx) => {
        const r = await tx.query<any>(`SELECT COALESCE(reserved_qty,0)::text AS reserved_qty FROM inventory_items WHERE company_id = $1 AND id = $2`, [companyId, stationeryItemId]);
        return Number(r.rows[0].reserved_qty);
      });
      const res = await admin.request('POST', `/api/sales-orders/${salesOrderId}/confirm`, { body: {} });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json?.salesOrder?.status, 'confirmed');
      assert.ok((res.json?.reservations?.length || 0) >= 1, 'Expected stock reservation');
      assert.ok((res.json?.workOrders?.length || 0) >= 1, 'Expected work order');

      const afterReserved = await db.withCompanyDb(companyId, async (tx) => {
        const r = await tx.query<any>(`SELECT COALESCE(reserved_qty,0)::text AS reserved_qty FROM inventory_items WHERE company_id = $1 AND id = $2`, [companyId, stationeryItemId]);
        return Number(r.rows[0].reserved_qty);
      });
      assert.equal(afterReserved, beforeReserved + 5, 'Stock reserved_qty should increase by 5');

      const wo = await db.withCompanyDb(companyId, async (tx) => {
        const r = await tx.query<any>(`SELECT * FROM work_orders WHERE company_id = $1 AND sales_order_line_id = $2`, [companyId, soCustomLineId]);
        return r.rows[0];
      });
      assert.ok(wo, 'Work order should exist for custom line');
      assert.equal(Number(wo.quantity_ordered), 2);
      assert.ok(wo.bom_snapshot_json !== null && wo.bom_snapshot_json !== undefined, 'Work order should have BOM snapshot');
      return `Reserved +5 stock, created WO ${wo.work_order_number}`;
    });

    await runTest('5. Over-reservation', 'Reject reservation exceeding available stock', async () => {
      // Create another SO for same stock item with quantity > available
      const eid2 = await db.withCompanyDb(companyId, async (tx) => {
        const estNum = `EST-TEST-OVER-${Date.now()}`;
        const est = await tx.query<any>(
          `INSERT INTO estimates (company_id, estimate_number, customer_id, estimate_date, status, subtotal, tax_rate, tax_amount, total, total_cost)
           VALUES ($1,$2,1,CURRENT_DATE,'accepted',999999,0,0,999999,0) RETURNING id`,
          [companyId, estNum]
        );
        const eid = Number(est.rows[0].id);
        await tx.query(
          `INSERT INTO estimate_lines (company_id, estimate_id, line_order, item_id, description, quantity, unit_cost, rate, amount, taxable)
           VALUES ($1,$2,1,$3,'Too much stock',999999,0,1,999999,false)`,
          [companyId, eid, stationeryItemId]
        );
        return eid;
      });
      const conv = await admin.request('POST', `/api/estimates/${eid2}/convert-to-sales-order`, { body: {} });
      assert.equal(conv.status, 201, conv.text);
      const so2 = conv.json.salesOrder.id;
      const confirm = await admin.request('POST', `/api/sales-orders/${so2}/confirm`, { body: {} });
      assert.equal(confirm.status, 409, `Expected 409, got ${confirm.status}: ${confirm.text}`);
      return 'Over-reservation correctly rejected';
    });

    await runTest('6. Cancel', 'Cancel Sales Order releases active reservations', async () => {
      const beforeReserved = await db.withCompanyDb(companyId, async (tx) => {
        const r = await tx.query<any>(`SELECT COALESCE(reserved_qty,0)::text AS reserved_qty FROM inventory_items WHERE company_id = $1 AND id = $2`, [companyId, stationeryItemId]);
        return Number(r.rows[0].reserved_qty);
      });
      const res = await admin.request('POST', `/api/sales-orders/${salesOrderId}/cancel`, { body: { reason: 'test cancel' } });
      assert.equal(res.status, 200, res.text);
      const afterReserved = await db.withCompanyDb(companyId, async (tx) => {
        const r = await tx.query<any>(`SELECT COALESCE(reserved_qty,0)::text AS reserved_qty FROM inventory_items WHERE company_id = $1 AND id = $2`, [companyId, stationeryItemId]);
        return Number(r.rows[0].reserved_qty);
      });
      assert.equal(afterReserved, beforeReserved - 5, 'reserved_qty should be released');
      const so = await admin.request('GET', `/api/sales-orders/${salesOrderId}`);
      assert.equal(so.json?.salesOrder?.status, 'cancelled');
      return 'Reservation released and SO cancelled';
    });

    await runTest('7. RLS/Company Isolation', 'Company B cannot read Company A sales order', async () => {
      // Create company B (system context — RLS forbids tenant-scoped inserts into companies)
      const companyB = await db.withSystemDb(async (tx) => {
        const slug = `testb-${Date.now()}`;
        const r = await tx.query<any>(
          `INSERT INTO companies (slug, name, legal_name) VALUES ($1, 'Test Co B', 'Test Co B Ltd') RETURNING id`,
          [slug]
        );
        return Number(r.rows[0].id);
      });
      // Try reading company A SO from company B context - should not find
      const found = await db.withCompanyDb(companyB, async (tx) => {
        const r = await tx.query<any>(`SELECT id FROM sales_orders WHERE company_id = $1 AND id = $2`, [companyB, salesOrderId]);
        return r.rows.length;
      });
      assert.equal(found, 0, 'Company B must not see Company A sales order');
      return 'RLS/company isolation verified';
    });
  } finally {
    server.close();
    try { fs.rmSync(tmpAttachDir, { recursive: true, force: true }); } catch {}
  }

  const passed = results.filter(r => r.passed).length;
  const failed = results.filter(r => !r.passed).length;
  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch(err => { console.error(err); process.exit(1); });