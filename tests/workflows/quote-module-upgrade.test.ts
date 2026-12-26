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
  try {
    const d = (await fn()) || 'OK';
    console.log(`  [PASS] (${Date.now() - start}ms) ${name} - ${d}`);
  } catch (e: any) {
    console.error(`  [FAIL] (${Date.now() - start}ms) ${name} - ${e?.message || e}`);
    throw e;
  }
}

class Client {
  cookie = '';
  constructor(private baseUrl: string) {}
  async req(method: string, p: string, body?: any) {
    const r = await fetch(`${this.baseUrl}${p}`, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const sc = r.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    const text = await r.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, text, json };
  }
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-quote-upgrade-'));
  const cfg = { ...loadServerConfig(), nodeEnv: 'test', isProduction: false, attachmentsDir: tmp };
  const db: ServerDatabase = await createServerDatabase(cfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const port = (server.address() as any).port;
  const admin = new Client(`http://127.0.0.1:${port}`);
  let companyId = 1;
  let stockItemId = 0;
  let customItemId = 0;
  let quoteId = 0;
  let salesOrderId = 0;

  try {
    await runTest('login admin', async () => {
      const r = await admin.req('POST', '/api/auth/login', { identifier: 'admin', password: 'PrintingAdmin#2026' });
      assert.equal(r.status, 200, r.text);
      companyId = r.json?.activeCompanyId || 1;
    });

    let stockMinRate = 5;
    let customMinRate = 0.5;
    await runTest('setup stock/custom items', async () => {
      const items = await db.withCompanyDb(companyId, async (tx) => {
        const r = await tx.query<any>(`SELECT id, item_type, name, sales_price::text FROM inventory_items WHERE company_id = $1 ORDER BY id ASC`, [companyId]);
        return r.rows;
      });
      const stock = items.find((i: any) => i.item_type === 'stationery');
      const custom = items.find((i: any) => i.item_type === 'printed_product' || i.item_type === 'printing_service');
      assert.ok(stock, 'Expected stationery item');
      assert.ok(custom, 'Expected custom/printed item');
      stockItemId = Number(stock.id);
      customItemId = Number(custom.id);
      stockMinRate = Math.max(5, Number(stock.sales_price || 0));
      customMinRate = Math.max(0.5, Number(custom.sales_price || 0));
      await db.withCompanyDb(companyId, async (tx) => {
        await tx.query(`UPDATE inventory_items SET on_hand = GREATEST(on_hand, 50), reserved_qty = 0 WHERE company_id = $1 AND id = $2`, [companyId, stockItemId]);
      });
    });

    await runTest('create mixed quote with print specs and deposit', async () => {
      const r = await admin.req('POST', '/api/quotes', {
        customerId: 1,
        title: 'Mixed Quote',
        validUntil: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
        taxRate: 0,
        lines: [
          { itemId: stockItemId, description: 'Stock paper', quantity: 10, rate: stockMinRate },
          {
            itemId: customItemId,
            description: 'Business cards',
            quantity: 1000,
            rate: customMinRate,
            depositPercent: 50,
            preDeliveryInvoiceAllowed: true,
            printSpec: { paper: '350gsm', dimensions: '90x55mm', sidesOrColors: '4/4', finishing: 'Matte lamination', artworkProofStatus: 'Awaiting proof' },
          },
        ],
      });
      assert.equal(r.status, 201, r.text);
      quoteId = Number(r.json?.quote?.id);
      assert.ok(quoteId > 0);
      const v = r.json?.versions?.[0];
      assert.ok(Array.isArray(v?.lines));
      const customLine = v.lines.find((l: any) => Number(l.itemId) === customItemId);
      assert.equal(customLine?.fulfillmentType, 'custom_print');
      assert.equal(customLine?.printSpec?.paper, '350gsm');
      assert.equal(Number(customLine?.depositPercent), 50);
      assert.equal(customLine?.preDeliveryInvoiceAllowed, true);
      const stockLine = v.lines.find((l: any) => Number(l.itemId) === stockItemId);
      assert.equal(stockLine?.fulfillmentType, 'stock');
    });

    await runTest('quote revision/versioning on sent quote', async () => {
      const sent = await admin.req('POST', `/api/quotes/${quoteId}/status`, { status: 'sent' });
      assert.equal(sent.status, 200, sent.text);
      const rev = await admin.req('POST', `/api/quotes/${quoteId}/versions`, {
        lines: [
          { itemId: stockItemId, description: 'Stock paper revised', quantity: 12, rate: stockMinRate },
          { itemId: customItemId, description: 'Business cards revised', quantity: 1200, rate: customMinRate, depositPercent: 40, printSpec: { paper: '350gsm silk', dimensions: '90x55mm', sidesOrColors: '4/4', finishing: 'Spot UV', artworkProofStatus: 'Approved' } },
        ],
      });
      assert.equal(rev.status, 201, rev.text);
      assert.equal(Number(rev.json?.quote?.current_version), 2);
      assert.equal(rev.json?.versions?.length, 2);
    });

    await runTest('status transition validation and re-send after revision', async () => {
      const detail = await admin.req('GET', `/api/quotes/${quoteId}`);
      assert.equal(detail.status, 200, detail.text);
      // Revision of a sent quote moves it back to draft; draft->converted is invalid
      assert.equal(detail.json?.quote?.status, 'draft');
      const bad = await admin.req('POST', `/api/quotes/${quoteId}/status`, { status: 'converted' });
      assert.equal(bad.status, 409, bad.text);
      const sent = await admin.req('POST', `/api/quotes/${quoteId}/status`, { status: 'sent' });
      assert.equal(sent.status, 200, sent.text);
    });

    await runTest('accept and convert to sales order carrying specs/BOM/deposit', async () => {
      const acc = await admin.req('POST', `/api/quotes/${quoteId}/status`, { status: 'accepted' });
      assert.equal(acc.status, 200, acc.text);

      const conv = await admin.req('POST', `/api/estimates/${quoteId}/convert-to-sales-order`, {});
      if (conv.status !== 201) console.error('CONVERT_FAIL', conv.status, conv.text);
      assert.equal(conv.status, 201, conv.text);
      salesOrderId = Number(conv.json?.salesOrder?.id);
      assert.ok(salesOrderId > 0);

      const so = await admin.req('GET', `/api/sales-orders/${salesOrderId}`);
      assert.equal(so.status, 200, so.text);
      const lines = so.json?.salesOrder?.lines || [];
      assert.equal(lines.length, 2);

      const customSoLine = lines.find((l: any) => Number(l.item_id) === customItemId);
      assert.ok(customSoLine, 'custom line present');
      assert.equal(customSoLine.fulfillment_type, 'custom_print');
      assert.equal(Boolean(customSoLine.pre_delivery_invoice_allowed), true);
      assert.equal(Number(customSoLine.deposit_percent), 40);
      const spec = customSoLine.spec_json || {};
      assert.equal(spec.paper, '350gsm silk');
      assert.equal(spec.artworkProofStatus, 'Approved');

      const stockSoLine = lines.find((l: any) => Number(l.item_id) === stockItemId);
      assert.ok(stockSoLine, 'stock line present');
      assert.equal(stockSoLine.fulfillment_type, 'stock');

      const quoteAfter = await admin.req('GET', `/api/quotes/${quoteId}`);
      assert.equal(quoteAfter.status, 200, quoteAfter.text);
      assert.equal(quoteAfter.json?.quote?.status, 'converted_to_sales_order');
      assert.equal(Number(quoteAfter.json?.quote?.sales_order_id), salesOrderId);
    });
  } finally {
    server.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
  console.log('Quote module upgrade tests passed');
}

main().catch((e) => { console.error(e); process.exit(1); });
