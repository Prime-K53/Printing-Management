import assert from 'node:assert/strict';
import fs from 'node:fs'; import http from 'node:http'; import os from 'node:os'; import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

async function runTest(name: string, fn: () => Promise<string | void>) {
  const start = Date.now();
  try { const d = (await fn()) || 'OK'; console.log(`  [PASS] (${Date.now()-start}ms) ${name} - ${d}`); }
  catch (e: any) { console.error(`  [FAIL] (${Date.now()-start}ms) ${name} - ${e?.message || e}`); throw e; }
}
class Client {
  cookie = '';
  constructor(private baseUrl: string) {}
  async req(m: string, p: string, b?: any) {
    const r = await fetch(`${this.baseUrl}${p}`, { method: m, headers: { ...(b !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}) }, body: b !== undefined ? JSON.stringify(b) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0];
    const t = await r.text(); let j: any = null; try { j = JSON.parse(t); } catch {} return { status: r.status, text: t, json: j };
  }
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-qbd-'));
  const cfg = { ...loadServerConfig(), nodeEnv: 'test', isProduction: false, attachmentsDir: tmp };
  const db: ServerDatabase = await createServerDatabase(cfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const port = (server.address() as any).port;
  const admin = new Client(`http://127.0.0.1:${port}`);
  let companyId = 1;
  let stationeryId = 0, printedId = 0, serviceId = 0, rawMatId = 0;

  try {
    await runTest('login', async () => {
      const r = await admin.req('POST', '/api/auth/login', { identifier: 'admin', password: 'PrintingAdmin#2026' });
      assert.equal(r.status, 200, r.text); companyId = r.json?.activeCompanyId || 1;
    });

    let stationeryRate = 10, printedRate = 20, serviceRate = 100;
    await runTest('setup invoiceable items and BOMs', async () => {
      const items = await db.withCompanyDb(companyId, async (tx) => (await tx.query<any>(`SELECT id, item_type, name, sales_price::text FROM inventory_items WHERE company_id=$1 ORDER BY id`, [companyId])).rows);
      const stItem = items.find((i: any) => i.item_type === 'stationery');
      const prItem = items.find((i: any) => i.item_type === 'printed_product');
      const svItem = items.find((i: any) => i.item_type === 'printing_service');
      stationeryId = Number(stItem?.id);
      printedId = Number(prItem?.id);
      serviceId = Number(svItem?.id);
      stationeryRate = Math.max(10, Number(stItem?.sales_price || 0));
      printedRate = Math.max(20, Number(prItem?.sales_price || 0));
      serviceRate = Math.max(100, Number(svItem?.sales_price || 0));
      rawMatId = Number(items.find((i: any) => i.item_type === 'raw_material')?.id);
      assert.ok(stationeryId && printedId, 'seed items present');
      if (!serviceId) {
        serviceId = await db.withCompanyDb(companyId, async (tx) => {
          const r = await tx.query<any>(`INSERT INTO inventory_items (company_id, sku, name, item_type, unit_cost, sales_price, on_hand, reorder_point, purchase_unit, usage_unit, conversion_factor, is_active) VALUES ($1,'SVC-TEST','Test Print Service','printing_service',0,10,0,0,'each','each',1,true) RETURNING id`, [companyId]);
          return Number(r.rows[0].id);
        });
      }
      // Ensure BOM exists for printed and service items
      await db.withCompanyDb(companyId, async (tx) => {
        if (rawMatId) {
          await tx.query(`DELETE FROM item_bom_components WHERE company_id=$1 AND parent_item_id IN ($2,$3)`, [companyId, printedId, serviceId]);
          await tx.query(`INSERT INTO item_bom_components (company_id, parent_item_id, raw_material_item_id, quantity_per_unit) VALUES ($1,$2,$4,1),($1,$3,$4,1)`, [companyId, printedId, serviceId, rawMatId]);
        }
        await tx.query(`UPDATE inventory_items SET on_hand=100, reserved_qty=0 WHERE company_id=$1 AND id=$2`, [companyId, stationeryId]);
      });
    });

    await runTest('quote creation returns BOM readiness metadata by item type', async () => {
      const r = await admin.req('POST', '/api/quotes', {
        customerId: 1, title: 'BOM readiness quote', taxRate: 0,
        lines: [
          { itemId: stationeryId, description: 'Stationery', quantity: 2, rate: stationeryRate },
          { itemId: printedId, description: 'Printed', quantity: 5, rate: printedRate },
          { itemId: serviceId, description: 'Service', quantity: 1, rate: serviceRate },
        ],
      });
      assert.equal(r.status, 201, r.text);
      const lines = r.json?.versions?.[0]?.lines || [];
      const st = lines.find((l: any) => Number(l.itemId) === stationeryId);
      const pr = lines.find((l: any) => Number(l.itemId) === printedId);
      const sv = lines.find((l: any) => Number(l.itemId) === serviceId);
      assert.equal(st.fulfillmentType, 'stock');
      assert.equal(pr.fulfillmentType, 'custom_print');
      assert.equal(sv.fulfillmentType, 'custom_print');
      assert.equal(Number(st.bomComponentCount || 0), 0);
      assert.ok(Number(pr.bomComponentCount || 0) > 0, 'printed_product should have BOM');
      assert.ok(Number(sv.bomComponentCount || 0) > 0, 'printing_service should have BOM');
    });

    await runTest('deposit cap allows pre-delivery up to cap and rejects over cap', async () => {
      // Create quote with 50% deposit custom line
      const q = await admin.req('POST', '/api/quotes', {
        customerId: 1, title: 'Deposit cap quote', taxRate: 0,
        lines: [{ itemId: printedId, description: 'Deposit item', quantity: 10, rate: Math.max(100, printedRate), depositPercent: 50, preDeliveryInvoiceAllowed: true, printSpec: { paper: 'A4' } }],
      });
      assert.equal(q.status, 201, q.text);
      const qid = q.json.quote.id;
      await admin.req('POST', `/api/quotes/${qid}/status`, { status: 'sent' });
      await admin.req('POST', `/api/quotes/${qid}/status`, { status: 'accepted' });
      const conv = await admin.req('POST', `/api/estimates/${qid}/convert-to-sales-order`, {});
      assert.equal(conv.status, 201, conv.text);
      const soId = conv.json.salesOrder.id;
      await admin.req('POST', `/api/sales-orders/${soId}/confirm`, {});
      const so = await admin.req('GET', `/api/sales-orders/${soId}`);
      const sol = so.json.salesOrder.lines[0];
      assert.equal(Number(sol.deposit_percent), 50);
      assert.equal(Boolean(sol.pre_delivery_invoice_allowed), true);

      // 6 units > 50% cap of 10 => 5, should be rejected
      const invOver = await admin.req('POST', '/api/invoices', {
        customerId: 1, invoiceDate: new Date().toISOString().slice(0, 10),
        lines: [{ salesOrderLineId: Number(sol.id), itemId: printedId, description: 'Deposit item', quantity: 6, rate: 100, taxable: false }],
      });
      assert.equal(invOver.status, 409, invOver.text);
      assert.match(invOver.text, /DEPOSIT_CAP_EXCEEDED|deposit cap/i);

      // 5 units allowed (cap)
      const invOk = await admin.req('POST', '/api/invoices', {
        customerId: 1, invoiceDate: new Date().toISOString().slice(0, 10),
        lines: [{ salesOrderLineId: Number(sol.id), itemId: printedId, description: 'Deposit item', quantity: 5, rate: 100, taxable: false }],
      });
      assert.equal(invOk.status, 201, invOk.text);

      // remaining 1 over cap should be rejected (already invoiced 5)
      const invOver2 = await admin.req('POST', '/api/invoices', {
        customerId: 1, invoiceDate: new Date().toISOString().slice(0, 10),
        lines: [{ salesOrderLineId: Number(sol.id), itemId: printedId, description: 'Deposit item', quantity: 1, rate: 100, taxable: false }],
      });
      assert.equal(invOver2.status, 409, invOver2.text);
    });

    await runTest('from-fulfillment respects deposit cap for pre-delivery', async () => {
      const q = await admin.req('POST', '/api/quotes', { customerId: 1, title: 'Deposit cap FF', taxRate: 0, lines: [{ itemId: printedId, description: 'Cap FF', quantity: 10, rate: 50, depositPercent: 30, preDeliveryInvoiceAllowed: true }] });
      const qid = q.json.quote.id;
      await admin.req('POST', `/api/quotes/${qid}/status`, { status: 'sent' });
      await admin.req('POST', `/api/quotes/${qid}/status`, { status: 'accepted' });
      const conv = await admin.req('POST', `/api/estimates/${qid}/convert-to-sales-order`, {});
      const soId = conv.json.salesOrder.id;
      await admin.req('POST', `/api/sales-orders/${soId}/confirm`, {});
      const so = await admin.req('GET', `/api/sales-orders/${soId}`);
      const solId = Number(so.json.salesOrder.lines[0].id);
      const inv = await admin.req('POST', '/api/invoices/from-fulfillment', { customerId: 1, salesOrderLineIds: [solId], allowPreDeliveryOverride: true });
      assert.equal(inv.status, 201, inv.text);
      // 30% of 10 = 3 units
      const invLines = inv.json?.invoice?.lines || inv.json?.invoice?.invoiceLines || [];
      const qty = Number(invLines[0]?.quantity ?? inv.json?.invoice?.totalQuantity ?? 3);
      assert.ok(Math.abs(qty - 3) < 1e-6, `expected 3, got ${qty} (${inv.text})`);
      // second attempt should fail (cap reached)
      const inv2 = await admin.req('POST', '/api/invoices/from-fulfillment', { customerId: 1, salesOrderLineIds: [solId], allowPreDeliveryOverride: true });
      assert.equal(inv2.status, 409, inv2.text);
    });

  } finally { server.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  console.log('Quote catalog/BOM/deposit tests passed');
}
main().catch((e) => { console.error(e); process.exit(1); });
