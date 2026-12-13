import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

async function runTest(name: string, fn: () => Promise<string | void>) {
  const start = Date.now();
  try { const details = (await fn()) || 'OK'; console.log(`  [PASS] (${Date.now()-start}ms) ${name} — ${details}`); }
  catch (err: any) { console.error(`  [FAIL] (${Date.now()-start}ms) ${name} — ${err?.message || err}`); throw err; }
}
class Client {
  cookie = '';
  constructor(private baseUrl: string) {}
  async req(method: string, p: string, body?: any) {
    const res = await fetch(`${this.baseUrl}${p}`, { method, headers: { ...(body !== undefined ? {'Content-Type':'application/json'} : {}), ...(this.cookie ? {Cookie: this.cookie} : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    const text = await res.text(); let json: any = null; try { json = JSON.parse(text); } catch {}
    return { status: res.status, text, json };
  }
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-phase2-'));
  const cfg = { ...loadServerConfig(), nodeEnv: 'test', isProduction: false, attachmentsDir: tmp };
  const db: ServerDatabase = await createServerDatabase(cfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const port = (server.address() as any).port;
  const admin = new Client(`http://127.0.0.1:${port}`);
  let companyId = 1; let stockItemId = 0; let soId = 0; let solId = 0; let dnId = 0;

  try {
    await runTest('login', async () => {
      const r = await admin.req('POST', '/api/auth/login', { identifier: 'admin', password: 'PrintingAdmin#2026' });
      assert.equal(r.status, 200); companyId = r.json?.activeCompanyId || 1;
    });

    await runTest('setup SO with stock line', async () => {
      const item = await db.withCompanyDb(companyId, async (tx) => {
        const r = await tx.query<any>(`SELECT id FROM inventory_items WHERE company_id=$1 AND item_type='stationery' ORDER BY id ASC LIMIT 1`, [companyId]);
        return Number(r.rows[0].id);
      });
      stockItemId = item;
      await db.withCompanyDb(companyId, async (tx) => { await tx.query(`UPDATE inventory_items SET on_hand=20, reserved_qty=0 WHERE company_id=$1 AND id=$2`, [companyId, stockItemId]); });
      const eid = await db.withCompanyDb(companyId, async (tx) => {
        const e = await tx.query<any>(`INSERT INTO estimates (company_id,estimate_number,customer_id,estimate_date,status,subtotal,tax_rate,tax_amount,total,total_cost) VALUES ($1,$2,1,CURRENT_DATE,'accepted',500,0,0,500,0) RETURNING id`, [companyId, `EST-P2-${Date.now()}`]);
        const id = Number(e.rows[0].id);
        await tx.query(`INSERT INTO estimate_lines (company_id,estimate_id,line_order,item_id,description,quantity,unit_cost,rate,amount,taxable) VALUES ($1,$2,1,$3,'Stock',5,0,100,500,false)`, [companyId, id, stockItemId]);
        return id;
      });
      const conv = await admin.req('POST', `/api/estimates/${eid}/convert-to-sales-order`, {});
      assert.equal(conv.status, 201, conv.text); soId = conv.json.salesOrder.id;
      const conf = await admin.req('POST', `/api/sales-orders/${soId}/confirm`, {});
      assert.equal(conf.status, 200, conf.text);
      const so = await admin.req('GET', `/api/sales-orders/${soId}`);
      solId = Number(so.json.salesOrder.lines[0].id);
      return `SO ${soId} line ${solId}`;
    });

    await runTest('pre-delivery invoice blocked', async () => {
      const r = await admin.req('POST', '/api/invoices/from-fulfillment', { customerId: 1, salesOrderLineIds: [solId] });
      assert.equal(r.status, 409, r.text);
    });

    await runTest('delivery consumes reservation and on_hand', async () => {
      const before = await db.withCompanyDb(companyId, async (tx) => {
        const r = await tx.query<any>(`SELECT on_hand::text, COALESCE(reserved_qty,0)::text AS reserved_qty FROM inventory_items WHERE company_id=$1 AND id=$2`, [companyId, stockItemId]);
        return { onHand: Number(r.rows[0].on_hand), reserved: Number(r.rows[0].reserved_qty) };
      });
      const dn = await admin.req('POST', '/api/delivery/notes', { customerId: 1, dispatchDate: new Date().toISOString().slice(0,10), lines: [{ description: 'Stock', quantityDispatched: 5, salesOrderLineId: solId }] });
      assert.equal(dn.status, 201, dn.text); dnId = dn.json.deliveryNote.id;
      const disp = await admin.req('POST', `/api/delivery/notes/${dnId}/dispatch`, {});
      assert.equal(disp.status, 200, disp.text);
      const testSig = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d4948445200000040000000200806000000aa6971de' + '00'.repeat(90), 'hex').toString('base64');
      const del = await admin.req('POST', `/api/delivery/notes/${dnId}/deliver`, {
        recipientName: 'Test',
        signatureDataUrl: testSig,
        gps: { latitude: -13.9626, longitude: 33.7741, accuracyMeters: 10 },
      });
      assert.equal(del.status, 200, del.text);
      const after = await db.withCompanyDb(companyId, async (tx) => {
        const r = await tx.query<any>(`SELECT on_hand::text, COALESCE(reserved_qty,0)::text AS reserved_qty FROM inventory_items WHERE company_id=$1 AND id=$2`, [companyId, stockItemId]);
        return { onHand: Number(r.rows[0].on_hand), reserved: Number(r.rows[0].reserved_qty) };
      });
      assert.equal(after.onHand, before.onHand - 5);
      assert.equal(after.reserved, before.reserved - 5);
      return `on_hand ${before.onHand}->${after.onHand}, reserved ${before.reserved}->${after.reserved}`;
    });

    await runTest('fulfillment invoice allowed after delivery', async () => {
      const r = await admin.req('POST', '/api/invoices/from-fulfillment', { customerId: 1, salesOrderLineIds: [solId] });
      assert.equal(r.status, 201, r.text);
      assert.ok(r.json.invoice?.id);
    });

    await runTest('double invoice blocked (nothing to invoice)', async () => {
      const r = await admin.req('POST', '/api/invoices/from-fulfillment', { customerId: 1, salesOrderLineIds: [solId] });
      assert.equal(r.status, 409, r.text);
    });
  } finally {
    server.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
  console.log('Phase 2 tests passed');
}

main().catch((e) => { console.error(e); process.exit(1); });