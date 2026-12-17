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
    const detail = (await fn()) || 'OK';
    console.log(`  [PASS] (${Date.now() - start}ms) ${name} — ${detail}`);
  } catch (err: any) {
    console.error(`  [FAIL] (${Date.now() - start}ms) ${name} — ${err?.message || err}`);
    throw err;
  }
}

class Client {
  cookie = '';
  constructor(private baseUrl: string) {}
  async req(method: string, route: string, body?: any) {
    const res = await fetch(`${this.baseUrl}${route}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, text, json };
  }
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-so-oneclick-'));
  const cfg = { ...loadServerConfig(), nodeEnv: 'test', isProduction: false, attachmentsDir: tmp };
  const db: ServerDatabase = await createServerDatabase(cfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as any).port;
  const admin = new Client(`http://127.0.0.1:${port}`);
  let companyId = 1;
  let customerId = 1;
  let paperId = 0;
  let tonerId = 0;
  let stationeryId = 0;
  let printedBookId = 0;

  try {
    await runTest('login & seed authoritative BOM + stationery items', async () => {
      const login = await admin.req('POST', '/api/auth/login', {
        identifier: 'admin',
        password: 'PrintingAdmin#2026',
      });
      assert.equal(login.status, 200);
      companyId = login.json?.activeCompanyId || 1;

      const custRes = await admin.req('GET', '/api/customers');
      assert.equal(custRes.status, 200);
      customerId = Number(custRes.json.customers[0].id);

      const pRes = await admin.req('POST', '/api/inventory', {
        sku: `RM-P-${Date.now()}`,
        name: 'A4 Bond 80gsm Test',
        itemType: 'raw_material',
        purchaseUnit: 'Ream',
        usageUnit: 'Sheet',
        conversionFactor: 500,
        purchaseUnitCost: 16500,
        costBasis: 'purchase',
        onHand: 1000,
      });
      assert.equal(pRes.status, 201, pRes.text);
      paperId = Number(pRes.json.item.id);

      const tRes = await admin.req('POST', '/api/inventory', {
        sku: `RM-T-${Date.now()}`,
        name: 'Kyocera Toner Test',
        itemType: 'raw_material',
        purchaseUnit: 'Cartridge',
        usageUnit: 'Impression',
        conversionFactor: 20000,
        purchaseUnitCost: 70000,
        costBasis: 'purchase',
        onHand: 5000,
      });
      assert.equal(tRes.status, 201, tRes.text);
      tonerId = Number(tRes.json.item.id);

      const sRes = await admin.req('POST', '/api/inventory', {
        sku: `ST-P-${Date.now()}`,
        name: 'Exercise Pen Pack',
        itemType: 'stationery',
        usageUnit: 'Pack',
        conversionFactor: 1,
        unitCost: 200,
        salesPrice: 500,
        onHand: 50,
      });
      assert.equal(sRes.status, 201, sRes.text);
      stationeryId = Number(sRes.json.item.id);

      const bRes = await admin.req('POST', '/api/inventory', {
        sku: `BOOK-${Date.now()}`,
        name: 'Custom School Exercise Book',
        itemType: 'printed_product',
        usageUnit: 'Book',
        unitCost: 2800,
        salesPrice: 6500,
        isTaxable: false,
      });
      assert.equal(bRes.status, 201, bRes.text);
      printedBookId = Number(bRes.json.item.id);

      const bomRes = await admin.req('PUT', `/api/inventory/${printedBookId}/bom`, {
        bomLines: [
          { rawMaterialItemId: paperId, quantityPerUnit: 70 },
          { rawMaterialItemId: tonerId, quantityPerUnit: 140 },
        ],
      });
      assert.equal(bomRes.status, 200, bomRes.text);
    });

    await runTest('one-click complete-and-invoice deducts BOM + wastage + stock once, updates reports & GL, and locks duplicates', async () => {
      // Create accepted quotation with 2 printed books + 4 stationery packs
      const estId = await db.withCompanyDb(companyId, async tx => {
        const est = await tx.query<any>(
          `INSERT INTO estimates (
             company_id, estimate_number, customer_id, estimate_date, status,
             subtotal, tax_rate, tax_amount, total, total_cost
           ) VALUES (
             $1, $2, $3, CURRENT_DATE, 'accepted',
             15000, 0, 0, 15000, 6400
           ) RETURNING id`,
          [companyId, `EST-OC-${Date.now()}`, customerId]
        );
        const id = Number(est.rows[0].id);
        await tx.query(
          `INSERT INTO estimate_lines (company_id, estimate_id, line_order, item_id, description, quantity, unit_cost, rate, amount, taxable)
           VALUES
             ($1, $2, 1, $3, 'Custom School Exercise Book', 2, 2800, 6500, 13000, false),
             ($1, $2, 2, $4, 'Exercise Pen Pack', 4, 200, 500, 2000, false)`,
          [companyId, id, printedBookId, stationeryId]
        );
        return id;
      });

      const conv = await admin.req('POST', `/api/estimates/${estId}/convert-to-sales-order`, {});
      assert.equal(conv.status, 201, conv.text);
      const soId = Number(conv.json.salesOrder.id);

      // Workspace before completion should expose bomComponents and allow delivery + invoice
      const wsBefore = await admin.req('GET', `/api/sales-orders/${soId}/workspace`);
      assert.equal(wsBefore.status, 200, wsBefore.text);
      assert.equal(wsBefore.json.workspace.permissions.canInvoice, true);
      const printLine = wsBefore.json.workspace.lines.find(
        (l: any) => Number(l.itemId) === printedBookId
      );
      assert.ok(printLine);
      assert.equal(printLine.bomComponents.length, 2);
      const wsPaper = printLine.bomComponents.find((c: any) => Number(c.rawMaterialItemId) === paperId);
      assert.equal(Number(wsPaper.plannedTotalQty), 140);
      assert.equal(Number(wsPaper.usageUnitCost), 33);

      // Complete & Invoice in ONE call on a DRAFT SO (tests auto-confirm too!) with BOM wastage
      // Wastage: 10 sheets paper (K330) + 20 toner impressions (K70) = K400 total wastage
      const res = await admin.req('POST', `/api/sales-orders/${soId}/complete-and-invoice`, {
        invoiceDate: new Date().toISOString().slice(0, 10),
        recipientName: 'School Bursar',
        wastageLines: [
          {
            salesOrderLineId: Number(printLine.id),
            rawMaterialItemId: paperId,
            wasteUsageQty: 10,
            wasteReason: 'Feeder jam during setup',
          },
          {
            salesOrderLineId: Number(printLine.id),
            rawMaterialItemId: tonerId,
            wasteUsageQty: 20,
            wasteReason: 'Alignment test sheets',
          },
        ],
        idempotencyKey: `idem-oc-${soId}`,
      });
      assert.equal(res.status, 201, res.text);
      // Pre-delivery invoice (no completeDelivery): DN stays Prepared and the
      // SO remains 'confirmed' until POD delivery below marks it fulfilled.
      assert.equal(res.json.salesOrder.status, 'confirmed');
      assert.equal(res.json.deliveryNote.status, 'prepared');
      assert.ok(res.json.invoice.id > 0);
      assert.equal(Number(res.json.wastage.totalWasteCost), 400);
      assert.equal(res.json.printingJobIds.length, 1);

      // Dispatch & complete POD on the generated Prepared delivery note without double-deducting stock!
      const dnId = Number(res.json.deliveryNote.id);
      const dispDn = await admin.req('POST', `/api/delivery/notes/${dnId}/dispatch`, {});
      assert.equal(dispDn.status, 200, dispDn.text);
      const testSig = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d4948445200000040000000200806000000aa6971de' + '00'.repeat(90), 'hex').toString('base64');
      const podDn = await admin.req('POST', `/api/delivery/notes/${dnId}/deliver`, {
        recipientName: 'School Bursar',
        signatureDataUrl: testSig,
        gps: { latitude: -13.9626, longitude: 33.7741, accuracyMeters: 10 },
      });
      assert.equal(podDn.status, 200, podDn.text);
      assert.equal(podDn.json.deliveryNote.status, 'delivered');

      // Verify exact stock balances & on_hand (NO double deduction!)
      const stockCheck = await db.withCompanyDb(companyId, async tx => {
        const items = await tx.query<any>(
          `SELECT id, on_hand::text, reserved_qty::text FROM inventory_items WHERE company_id = $1 AND id = ANY($2::BIGINT[])`,
          [companyId, [paperId, tonerId, stationeryId]]
        );
        const bals = await tx.query<any>(
          `SELECT item_id, SUM(qty)::text AS qty FROM stock_balances WHERE company_id = $1 AND item_id = ANY($2::BIGINT[]) GROUP BY item_id`,
          [companyId, [paperId, tonerId, stationeryId]]
        );
        const sols = await tx.query<any>(
          `SELECT qty_delivered::text, qty_invoiced::text, status FROM sales_order_lines WHERE company_id = $1 AND sales_order_id = $2`,
          [companyId, soId]
        );
        const dmg = await tx.query<any>(
          `SELECT item_id, quantity::text, reason_code, scrap_type, job_reference FROM stock_damages WHERE company_id = $1 AND job_reference = $2`,
          [companyId, res.json.salesOrder.salesOrderNumber]
        );
        const jmr = await tx.query<any>(
          `SELECT raw_material_item_id, planned_usage_qty::text, waste_usage_qty::text, issued_usage_qty::text, waste_reason
             FROM job_material_requirements WHERE company_id = $1 AND printing_job_id = $2`,
          [companyId, res.json.printingJobIds[0]]
        );
        const tb = await tx.query<any>(
          `SELECT COALESCE(SUM(debit),0)::numeric(19,4)::text AS dr, COALESCE(SUM(credit),0)::numeric(19,4)::text AS cr
             FROM journal_lines WHERE company_id = $1`,
          [companyId]
        );
        const gl5100 = await tx.query<any>(
          `SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::text AS net
             FROM journal_lines jl
             JOIN accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id
            WHERE jl.company_id = $1 AND a.code = '5100'`,
          [companyId]
        );
        return {
          items: items.rows,
          bals: bals.rows,
          sols: sols.rows,
          dmg: dmg.rows,
          jmr: jmr.rows,
          tb: tb.rows[0],
          gl5100: gl5100.rows[0],
        };
      });

      const byId = new Map(stockCheck.items.map((r: any) => [Number(r.id), r]));
      const balById = new Map(stockCheck.bals.map((r: any) => [Number(r.item_id), r]));

      // Paper: 1000 - (70*2 + 10) = 850
      assert.equal(Number(byId.get(paperId)!.on_hand), 850);
      assert.equal(Number(balById.get(paperId)!.qty), 850);
      // Toner: 5000 - (140*2 + 20) = 4700
      assert.equal(Number(byId.get(tonerId)!.on_hand), 4700);
      assert.equal(Number(balById.get(tonerId)!.qty), 4700);
      // Stationery: 50 - 4 = 46, reserved_qty = 0
      assert.equal(Number(byId.get(stationeryId)!.on_hand), 46);
      assert.equal(Number(byId.get(stationeryId)!.reserved_qty), 0);
      assert.equal(Number(balById.get(stationeryId)!.qty), 46);

      // All SO lines 100% delivered & invoiced
      for (const s of stockCheck.sols) {
        assert.equal(s.status, 'delivered');
        assert.equal(s.qty_delivered, s.qty_invoiced);
      }

      // Stock damages & job material requirements updated
      assert.equal(stockCheck.dmg.length, 2);
      assert.equal(stockCheck.jmr.length, 2);
      const jmrPaper = stockCheck.jmr.find((r: any) => Number(r.raw_material_item_id) === paperId);
      assert.equal(Number(jmrPaper.planned_usage_qty), 140);
      assert.equal(Number(jmrPaper.waste_usage_qty), 10);
      assert.equal(Number(jmrPaper.issued_usage_qty), 150);
      assert.equal(jmrPaper.waste_reason, 'Feeder jam during setup');

      // Ledger balanced & 5100 Spoilage Variance equals K400
      assert.equal(Number(stockCheck.tb.dr), Number(stockCheck.tb.cr));
      assert.equal(Number(stockCheck.gl5100.net), 400);

      // Material Consumption workspace + Printing Spoilage report show the wastage
      const paperCons = await admin.req('GET', `/api/inventory/${paperId}/consumption`);
      assert.equal(paperCons.status, 200);
      assert.equal(Number(paperCons.json.summary.totalWasteQty), 10);

      const spoilRpt = await admin.req('GET', '/api/reports/printing-spoilage');
      assert.equal(spoilRpt.status, 200, spoilRpt.text);
      assert.ok(Number(spoilRpt.json.totalSpoilageCost || spoilRpt.json.summary?.totalWasteCost || 0) >= 400);

      // DUPLICATE GUARDS:
      // 1) Same idempotencyKey replays safely without creating a 2nd invoice
      const replay = await admin.req('POST', `/api/sales-orders/${soId}/complete-and-invoice`, {
        invoiceDate: new Date().toISOString().slice(0, 10),
        recipientName: 'School Bursar',
        wastageLines: [
          {
            salesOrderLineId: Number(printLine.id),
            rawMaterialItemId: paperId,
            wasteUsageQty: 10,
            wasteReason: 'Feeder jam during setup',
          },
          {
            salesOrderLineId: Number(printLine.id),
            rawMaterialItemId: tonerId,
            wasteUsageQty: 20,
            wasteReason: 'Alignment test sheets',
          },
        ],
        idempotencyKey: `idem-oc-${soId}`,
      });
      assert.equal(replay.status, 201);
      assert.equal(replay.json.invoice.id, res.json.invoice.id);

      // 2) Second invoice attempt with fresh key MUST be blocked with 409
      const dupInv = await admin.req('POST', `/api/sales-orders/${soId}/complete-and-invoice`, {
        invoiceDate: new Date().toISOString().slice(0, 10),
        wastageLines: [],
        idempotencyKey: `idem-oc-dup-${soId}`,
      });
      assert.equal(dupInv.status, 409, dupInv.text);
      assert.equal(dupInv.json.code, 'SALES_ORDER_ALREADY_INVOICED');

      // 3) Fulfillment invoice endpoint on same line blocked
      const dupFromFulfil = await admin.req('POST', '/api/invoices/from-fulfillment', {
        customerId,
        salesOrderLineIds: [Number(printLine.id)],
      });
      assert.equal(dupFromFulfil.status, 409, dupFromFulfil.text);

      // 4) Second DN blocked with 409
      const dupDn = await admin.req('POST', '/api/delivery/notes', {
        customerId,
        dispatchDate: new Date().toISOString().slice(0, 10),
        lines: [{ description: 'Dup', quantityDispatched: 1, salesOrderLineId: Number(printLine.id) }],
      });
      assert.equal(dupDn.status, 409, dupDn.text);
      assert.equal(dupDn.json.code, 'DELIVERY_NOTE_ALREADY_EXISTS');

      // 5) Workspace permissions lock both actions in UI
      const wsAfter = await admin.req('GET', `/api/sales-orders/${soId}/workspace`);
      assert.equal(wsAfter.status, 200);
      assert.equal(wsAfter.json.workspace.permissions.canDeliver, false);
      assert.equal(wsAfter.json.workspace.permissions.canInvoice, false);
      assert.equal(wsAfter.json.workspace.salesOrder.invoicingStatus, 'invoiced');
      assert.equal(wsAfter.json.workspace.salesOrder.fulfilmentStatus, 'fulfilled');
    });

    await runTest('reuses existing prepared DN without creating a second DN and blocks duplicate DN creation', async () => {
      const estId = await db.withCompanyDb(companyId, async tx => {
        const est = await tx.query<any>(
          `INSERT INTO estimates (
             company_id, estimate_number, customer_id, estimate_date, status,
             subtotal, tax_rate, tax_amount, total, total_cost
           ) VALUES ($1, $2, $3, CURRENT_DATE, 'accepted', 6500, 0, 0, 6500, 2800)
           RETURNING id`,
          [companyId, `EST-DN1-${Date.now()}`, customerId]
        );
        const id = Number(est.rows[0].id);
        await tx.query(
          `INSERT INTO estimate_lines (company_id, estimate_id, line_order, item_id, description, quantity, unit_cost, rate, amount, taxable)
           VALUES ($1, $2, 1, $3, 'Custom School Exercise Book', 1, 2800, 6500, 6500, false)`,
          [companyId, id, printedBookId]
        );
        return id;
      });

      const conv = await admin.req('POST', `/api/estimates/${estId}/convert-to-sales-order`, {});
      assert.equal(conv.status, 201);
      const soId = Number(conv.json.salesOrder.id);
      const conf = await admin.req('POST', `/api/sales-orders/${soId}/confirm`, {});
      assert.equal(conf.status, 200);

      const ws1 = await admin.req('GET', `/api/sales-orders/${soId}/workspace`);
      const solId = Number(ws1.json.workspace.lines[0].id);

      // Create 1 prepared DN covering full line qty
      const dn1 = await admin.req('POST', '/api/delivery/notes', {
        customerId,
        dispatchDate: new Date().toISOString().slice(0, 10),
        lines: [{ description: 'Custom School Exercise Book', quantityDispatched: 1, salesOrderLineId: solId }],
      });
      assert.equal(dn1.status, 201, dn1.text);
      const dn1Id = Number(dn1.json.deliveryNote.id);

      // Attempting a 2nd DN while dn1 is pending MUST fail with 409 DELIVERY_NOTE_ALREADY_EXISTS
      const dn2 = await admin.req('POST', '/api/delivery/notes', {
        customerId,
        dispatchDate: new Date().toISOString().slice(0, 10),
        lines: [{ description: 'Custom School Exercise Book', quantityDispatched: 1, salesOrderLineId: solId }],
      });
      assert.equal(dn2.status, 409, dn2.text);
      assert.equal(dn2.json.code, 'DELIVERY_NOTE_ALREADY_EXISTS');

      // List & Workspace should hide Create DN (canDeliver=false) but keep Create Invoice (canInvoice=true)
      const listRes = await admin.req('GET', '/api/sales-orders');
      const row = listRes.json.salesOrders.find((r: any) => Number(r.id) === soId);
      assert.equal(row.can_deliver, false);
      assert.equal(row.can_invoice, true);

      // Complete & Invoice reuses dn1 instead of creating a second DN!
      const comp = await admin.req('POST', `/api/sales-orders/${soId}/complete-and-invoice`, {
        invoiceDate: new Date().toISOString().slice(0, 10),
        wastageLines: [{ salesOrderLineId: solId, rawMaterialItemId: paperId, wasteUsageQty: 5, wasteReason: 'Trim' }],
      });
      assert.equal(comp.status, 201, comp.text);
      assert.equal(comp.json.deliveryNote.id, dn1Id);
      assert.equal(comp.json.deliveryNote.status, 'prepared');

      const dnCount = await db.withCompanyDb(companyId, async tx => {
        const r = await tx.query<any>(
          `SELECT COUNT(DISTINCT delivery_note_id)::int AS c
             FROM delivery_note_lines
            WHERE company_id = $1 AND sales_order_line_id = $2`,
          [companyId, solId]
        );
        return Number(r.rows[0].c);
      });
      assert.equal(dnCount, 1);
    });
  } finally {
    server.close();
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {}
  }

  console.log('Sales Order One-Click Complete & Invoice + Wastage tests passed');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
