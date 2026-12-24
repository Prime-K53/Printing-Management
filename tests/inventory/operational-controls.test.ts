import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

interface TestRecord {
  name: string;
  passed: boolean;
  details: string;
}

const results: TestRecord[] = [];

async function runTest(name: string, fn: () => Promise<string | void>) {
  const start = Date.now();
  try {
    const details = (await fn()) || 'OK';
    results.push({ name, passed: true, details });
    console.log(`  [PASS] (${Date.now() - start}ms) ${name} — ${details}`);
  } catch (err: any) {
    const msg = err?.message || String(err);
    results.push({ name, passed: false, details: msg });
    console.error(`  [FAIL] (${Date.now() - start}ms) ${name} — ${msg}`);
  }
}

class CookieHttpClient {
  public cookie = '';
  constructor(private baseUrl: string) {}
  async request(
    method: string,
    pathname: string,
    options: { body?: unknown; headers?: Record<string, string> } = {}
  ): Promise<{ status: number; text: string; json: any }> {
    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers: {
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
        ...(options.headers || {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const pair = setCookie.split(';')[0];
      this.cookie = pair.endsWith('=') ? '' : pair;
    }
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json };
  }
}

function d4(v: unknown): bigint {
  const s = String(v ?? '0').trim();
  if (!s) return 0n;
  const neg = s.startsWith('-');
  const [i, f = ''] = s.replace(/^[+-]/, '').split('.');
  const val = BigInt(i || '0') * 10000n + BigInt((f + '0000').slice(0, 4));
  return neg ? -val : val;
}

async function main() {
  console.log('=== Operational Control & Inventory Management Regression Suite ===\n');
  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-opctrl-'));
  const testCfg = { ...loadServerConfig(), nodeEnv: 'test', isProduction: false, attachmentsDir: tmpAttachDir };
  const db: ServerDatabase = await createServerDatabase(testCfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const admin = new CookieHttpClient(baseUrl);
  const bookkeeper = new CookieHttpClient(baseUrl);
  const production = new CookieHttpClient(baseUrl);
  let companyId = 0;

  let paperId = 0;
  let tonerId = 0;
  let stationeryId = 0;
  let vendorId = 0;
  let customerId = 0;
  let poId = 0;
  let poLineId = 0;
  let variantId = 0;
  let jobId = 0;
  let dnId = 0;

  try {
    const loginRes = await admin.request('POST', '/api/auth/login', { body: { identifier: 'admin', password: 'PrintingAdmin#2026' } });
    assert.equal(loginRes.status, 200, loginRes.text);
    companyId = Number(loginRes.json.activeCompany.id);
    assert.equal((await bookkeeper.request('POST', '/api/auth/login', { body: { identifier: 'bookkeeper', password: 'PrintingAdmin#2026' } })).status, 200);
    assert.equal((await production.request('POST', '/api/auth/login', { body: { identifier: 'production', password: 'PrintingAdmin#2026' } })).status, 200);

    const invAcctRes = await admin.request('GET', '/api/accounts');
    const accounts: any[] = invAcctRes.json.accounts || [];
    const invAcct = accounts.find(a => a.code === '1200') || accounts.find(a => a.account_type === 'Inventory');
    const expAcct = accounts.find(a => a.code === '5000') || accounts.find(a => a.account_type === 'CostOfGoodsSold');
    const revAcct = accounts.find(a => a.code === '4000') || accounts.find(a => a.account_type === 'Income');
    assert.ok(invAcct && expAcct && revAcct, 'Required accounts missing');

    const vRes = await admin.request('POST', '/api/vendors', { body: { name: 'Ctrl Paper Ltd', companyName: 'Ctrl Paper Ltd' } });
    assert.equal(vRes.status, 201, vRes.text);
    vendorId = Number(vRes.json.vendor.id);

    const cRes = await admin.request('POST', '/api/customers', { body: { name: 'Ctrl Customer', companyName: 'Ctrl Customer Ltd' } });
    assert.equal(cRes.status, 201, cRes.text);
    customerId = Number(cRes.json.customer.id);

    // Create raw paper, raw toner, and stationery items with 0 opening stock
    const pRes = await admin.request('POST', '/api/inventory', {
      body: {
        sku: 'CTRL-PAP-A4',
        name: 'Ctrl Bond A4 Paper',
        itemType: 'raw_material',
        purchaseUnit: 'Ream',
        usageUnit: 'Sheet',
        conversionFactor: 500,
        purchaseUnitCost: 100,
        unitCost: 0.2,
        salesPrice: 0,
        reorderPoint: 1000,
        location: 'Main',
        assetAccountId: invAcct.id,
        cogsAccountId: expAcct.id,
        incomeAccountId: revAcct.id,
      },
    });
    assert.equal(pRes.status, 201, pRes.text);
    paperId = Number(pRes.json.item.id);

    const tRes = await admin.request('POST', '/api/inventory', {
      body: {
        sku: 'CTRL-TON-BLK',
        name: 'Ctrl Black Toner',
        itemType: 'raw_material',
        purchaseUnit: 'Cartridge',
        usageUnit: 'Impression',
        conversionFactor: 1000,
        purchaseUnitCost: 200,
        unitCost: 0.2,
        salesPrice: 0,
        reorderPoint: 200,
        location: 'Main',
        assetAccountId: invAcct.id,
        cogsAccountId: expAcct.id,
        incomeAccountId: revAcct.id,
      },
    });
    assert.equal(tRes.status, 201, tRes.text);
    tonerId = Number(tRes.json.item.id);

    const sRes = await admin.request('POST', '/api/inventory', {
      body: {
        sku: 'CTRL-STAT-PEN',
        name: 'Ctrl Ballpoint Pen',
        itemType: 'stationery',
        purchaseUnit: 'Box',
        usageUnit: 'Unit',
        conversionFactor: 1,
        purchaseUnitCost: 5,
        unitCost: 5,
        salesPrice: 10,
        location: 'Main',
        assetAccountId: invAcct.id,
        cogsAccountId: expAcct.id,
        incomeAccountId: revAcct.id,
        variants: [{ sku: 'CTRL-STAT-PEN-BLU', name: 'Blue', unitCost: 5, salesPrice: 10, onHand: 0 }],
      },
    });
    assert.equal(sRes.status, 201, sRes.text);
    stationeryId = Number(sRes.json.item.id);
    const vList = await admin.request('GET', `/api/inventory/${stationeryId}`);
    variantId = Number(vList.json.variants[0].id);

    // 1. Direct lot quantity blocked; metadata-only allowed
    await runTest('1. Direct lot quantity blocked', async () => {
      const bad = await admin.request('POST', '/api/inventory/lots', {
        body: { itemId: paperId, lotNumber: 'CTRL-LOT-BAD', quantityOnHand: 50 },
      });
      assert.equal(bad.status, 400, bad.text);
      assert.equal(bad.json.code, 'DIRECT_LOT_QUANTITY_BLOCKED');
      const ok = await admin.request('POST', '/api/inventory/lots', {
        body: { itemId: paperId, lotNumber: 'CTRL-LOT-META', quantityOnHand: 0 },
      });
      assert.equal(ok.status, 201, ok.text);
      return '400 blocked positive qty, 201 metadata-only';
    });

    // 2. Direct variant on_hand modification blocked
    await runTest('2. Direct variant on_hand edit blocked', async () => {
      const bad = await admin.request('PUT', `/api/inventory/${stationeryId}/variants`, {
        body: { variants: [{ id: variantId, sku: 'CTRL-STAT-PEN-BLU', name: 'Blue', unitCost: 5, salesPrice: 10, onHand: 99 }] },
      });
      assert.equal(bad.status, 400, bad.text);
      assert.equal(bad.json.code, 'DIRECT_STOCK_EDIT_BLOCKED');
      return '400 DIRECT_STOCK_EDIT_BLOCKED';
    });

    // 3. Requisition SoD: requester cannot approve own requisition; bookkeeper approves
    await runTest('3. Requisition SoD enforced', async () => {
      const reqRes = await admin.request('POST', '/api/requisitions', {
        body: {
          reqDate: '2026-11-10',
          purpose: 'Replenish paper and toner',
          lines: [
            { itemId: paperId, description: 'A4 Bond Reams', quantity: 10, estimatedRate: 100 },
            { itemId: tonerId, description: 'Black Toner', quantity: 2, estimatedRate: 200 },
          ],
        },
      });
      assert.equal(reqRes.status, 201, reqRes.text);
      const reqId = Number(reqRes.json.requisition.id);

      const selfApprove = await admin.request('POST', `/api/requisitions/${reqId}/approve`, { body: { note: 'Self' } });
      assert.equal(selfApprove.status, 403, selfApprove.text);
      assert.equal(selfApprove.json.code, 'REQUISITION_SELF_APPROVAL_BLOCKED');

      const otherApprove = await bookkeeper.request('POST', `/api/requisitions/${reqId}/approve`, { body: { note: 'Verified' } });
      assert.equal(otherApprove.status, 200, otherApprove.text);

      const poRes = await admin.request('POST', `/api/requisitions/${reqId}/convert-po`, {
        body: { vendorId, poDate: '2026-11-10', expectedDate: '2026-11-12' },
      });
      assert.equal(poRes.status, 201, poRes.text);
      poId = Number(poRes.json.purchaseOrder.id);
      const poLines = poRes.json.purchaseOrder.lines || [];
      poLineId = Number(poLines[0].id);
      return `self-approve blocked 403, bookkeeper approved req=${reqId} -> po=${poId}`;
    });

    // 4. Goods receipt records delivery ref, location, rejected qty, and syncs stock_balances
    await runTest('4. Goods receipt syncs stock_balances & tracks rejections', async () => {
      const poDetail = await admin.request('GET', `/api/purchase-orders`);
      const po = (poDetail.json.purchaseOrders || []).find((p: any) => Number(p.id) === poId);
      const tonerPoLineId = Number(po.lines[1].id);
      const grRes = await admin.request('POST', '/api/goods-receipts', {
        body: {
          purchaseOrderId: poId,
          receiptDate: '2026-11-11',
          deliveryReference: 'DN-SUP-7788',
          location: 'Main',
          lines: [
            { poLineId, receiveQty: 8, rejectedQty: 2, conditionStatus: 'partial_reject', conditionNote: '2 damp reams' },
            { poLineId: tonerPoLineId, receiveQty: 2, rejectedQty: 0, conditionStatus: 'accepted' },
          ],
        },
      });
      assert.equal(grRes.status, 201, grRes.text);

      const check = await db.withCompanyDb(companyId, async tx => {
        const it = await tx.query<any>(`SELECT on_hand::text FROM inventory_items WHERE company_id=$1 AND id=$2`, [companyId, paperId]);
        const sb = await tx.query<any>(`SELECT qty::text FROM stock_balances WHERE company_id=$1 AND item_id=$2 AND lower(location)='main'`, [companyId, paperId]);
        const grl = await tx.query<any>(`SELECT quantity_received::text, quantity_rejected::text, condition_status FROM goods_receipt_lines WHERE company_id=$1 AND po_line_id=$2`, [companyId, poLineId]);
        const mov = await tx.query<any>(`SELECT location FROM inventory_movements WHERE company_id=$1 AND item_id=$2 ORDER BY id DESC LIMIT 1`, [companyId, paperId]);
        return { onHand: it.rows[0].on_hand, bal: sb.rows[0]?.qty, grl: grl.rows[0], movLoc: mov.rows[0]?.location };
      });
      assert.equal(d4(check.onHand), 4000n * 10000n, `Expected 4000 sheets (8 reams * 500), got ${check.onHand}`);
      assert.equal(d4(check.bal), 4000n * 10000n, `stock_balances must match on_hand, got ${check.bal}`);
      assert.equal(d4(check.grl.quantity_rejected), 20000n);
      assert.equal(check.grl.condition_status, 'partial_reject');
      assert.equal(check.movLoc, 'Main');
      return '8 reams accepted (4000 sheets) in Main, 2 reams rejected, stock_balances synced';
    });

    // 5. recordStockDamage links FIFO/movement/GL to stock_damages.id
    await runTest('5. Stock damage links FIFO, movement & GL to stock_damages.id', async () => {
      const dmg = await admin.request('POST', `/api/inventory/${paperId}/damage`, {
        body: { quantity: 100, reason: 'Water damaged edge', reasonCode: 'water', location: 'Main', damageDate: '2026-11-12' },
      });
      assert.equal(dmg.status, 201, dmg.text);
      const damageId = Number(dmg.json.damage.damageId);
      const links = await db.withCompanyDb(companyId, async tx => {
        const alloc = await tx.query<any>(`SELECT source_id FROM inventory_lot_allocations WHERE company_id=$1 AND source_type='stock_damage' ORDER BY id DESC LIMIT 1`, [companyId]);
        const mov = await tx.query<any>(`SELECT source_id, location FROM inventory_movements WHERE company_id=$1 AND source_type='stock_damage' ORDER BY id DESC LIMIT 1`, [companyId]);
        const jt = await tx.query<any>(`SELECT source_id FROM journal_transactions WHERE company_id=$1 AND source_type='inventory_damage' ORDER BY id DESC LIMIT 1`, [companyId]);
        return { allocSrc: Number(alloc.rows[0]?.source_id), movSrc: Number(mov.rows[0]?.source_id), movLoc: mov.rows[0]?.location, jtSrc: Number(jt.rows[0]?.source_id) };
      });
      assert.equal(links.allocSrc, damageId, 'FIFO allocation source_id must equal stock_damages.id');
      assert.equal(links.movSrc, damageId, 'Movement source_id must equal stock_damages.id');
      assert.equal(links.jtSrc, damageId, 'Journal source_id must equal stock_damages.id');
      assert.equal(links.movLoc, 'Main');
      return `damageId=${damageId} linked across FIFO, movement & GL`;
    });

    // 6. Location-scoped blind stock count + recount flag + balanced posting
    await runTest('6. Blind location-scoped stock count & recount', async () => {
      const sc = await admin.request('POST', '/api/stock-counts', {
        body: { countDate: '2026-11-12', location: 'Main', blindCount: true, lines: [{ itemId: paperId, countedQty: 3890 }] },
      });
      assert.equal(sc.status, 201, sc.text);
      assert.equal(sc.json.stockCount.lines[0].systemQty, null, 'Blind count must hide systemQty');
      assert.equal(sc.json.stockCount.lines[0].varianceQty, null, 'Blind count must hide varianceQty');
      const countId = Number(sc.json.stockCount.countId);

      const rec = await admin.request('POST', `/api/stock-counts/${countId}/recount`, { body: { reason: 'Confirm outer rack' } });
      assert.equal(rec.status, 200, rec.text);
      assert.equal(rec.json.stockCount.recountRequested, true);

      const post = await admin.request('POST', `/api/stock-counts/${countId}/post`, { body: {} });
      assert.equal(post.status, 201, post.text);
      assert.equal(d4(post.json.stockCount.lines[0].varianceQty), -100000n);
      return `blind count ${sc.json.stockCount.countNumber} recounted & posted (-10 sheets)`;
    });

    // 7. Production controls: stage transitions, issue/return stock_balances sync, waste reason, reprint classification, cancelled/WIP completion guards
    await runTest('7. Production stage, wastage, stock_balances, reprint & completion guards', async () => {
      const jobRes = await admin.request('POST', '/api/printing/jobs', {
        body: {
          customerId,
          rawPaperItemId: paperId,
          rawTonerItemId: tonerId,
          title: 'Control Test Booklets',
          pages: 4,
          copies: 100,
          orderedQty: 100,
          printSide: 'Duplex',
          manualSellingPrice: 500,
          jobDate: '2026-11-13',
        },
      });
      assert.equal(jobRes.status, 201, jobRes.text);
      jobId = Number(jobRes.json.job.id);

      // Invalid stage jump draft -> completed blocked
      const badJump = await admin.request('POST', `/api/production/jobs/${jobId}/move-stage`, { body: { toStatus: 'completed' } });
      assert.equal(badJump.status, 409, badJump.text);
      assert.equal(badJump.json.code, 'INVALID_STAGE_TRANSITION');

      // Approve budget & issue materials
      assert.equal((await admin.request('POST', `/api/printing/jobs/${jobId}/approve-budget`, { body: {} })).status, 200);
      assert.equal((await admin.request('POST', `/api/printing/jobs/${jobId}/materials/issue`, { body: {} })).status, 200);

      // stock_balances must match on_hand after issue
      const afterIssue = await db.withCompanyDb(companyId, async tx => {
        const it = await tx.query<any>(`SELECT on_hand::text FROM inventory_items WHERE company_id=$1 AND id=$2`, [companyId, paperId]);
        const sb = await tx.query<any>(`SELECT COALESCE(SUM(qty),0)::text AS total FROM stock_balances WHERE company_id=$1 AND item_id=$2`, [companyId, paperId]);
        const mov = await tx.query<any>(`SELECT location FROM inventory_movements WHERE company_id=$1 AND item_id=$2 AND movement_type='production_consume' ORDER BY id DESC LIMIT 1`, [companyId, paperId]);
        return { onHand: it.rows[0].on_hand, bal: sb.rows[0].total, movLoc: mov.rows[0]?.location };
      });
      assert.equal(d4(afterIssue.onHand), d4(afterIssue.bal), `After issue stock_balances (${afterIssue.bal}) must equal on_hand (${afterIssue.onHand})`);
      assert.equal(afterIssue.movLoc, 'Main');

      // Waste without reason rejected
      const noReason = await admin.request('POST', `/api/printing/jobs/${jobId}/materials/consume`, {
        body: { lines: [{ rawMaterialItemId: paperId, actualGoodUsageQty: 150, wasteUsageQty: 10 }] },
      });
      assert.equal(noReason.status, 400, noReason.text);
      assert.equal(noReason.json.code, 'WASTE_REASON_REQUIRED');

      // Return unused material keeps stock_balances synced
      assert.equal((await admin.request('POST', `/api/printing/jobs/${jobId}/materials/consume`, {
        body: { lines: [{ rawMaterialItemId: paperId, actualGoodUsageQty: 150, wasteUsageQty: 10, wasteReason: 'Setup jam', wasteCategory: 'machine_setup' }] },
      })).status, 200);
      assert.equal((await admin.request('POST', `/api/printing/jobs/${jobId}/materials/return`, {
        body: { lines: [{ rawMaterialItemId: paperId, returnUsageQty: 40 }] },
      })).status, 200);

      const afterRet = await db.withCompanyDb(companyId, async tx => {
        const it = await tx.query<any>(`SELECT on_hand::text FROM inventory_items WHERE company_id=$1 AND id=$2`, [companyId, paperId]);
        const sb = await tx.query<any>(`SELECT COALESCE(SUM(qty),0)::text AS total FROM stock_balances WHERE company_id=$1 AND item_id=$2`, [companyId, paperId]);
        return { onHand: it.rows[0].on_hand, bal: sb.rows[0].total };
      });
      assert.equal(d4(afterRet.onHand), d4(afterRet.bal), 'After return stock_balances must equal on_hand');

      // Record production & QC so we can test delivery cancellation
      const opRes = await admin.request('POST', `/api/printing/jobs/${jobId}/operations`, {
        body: { stage: 'press_run', producedQtyAdded: 100, goodSheets: 150, spoilageSheets: 10, actualHours: 1, labourRatePerHour: 20, operationDate: '2026-11-13' },
      });
      assert.equal(opRes.status, 201, opRes.text);
      const qcRes = await admin.request('POST', `/api/printing/jobs/${jobId}/qc`, {
        body: { sampleSize: 10, defectCount: 0, approvedQty: 100, disposition: 'approved' },
      });
      assert.equal(qcRes.status, 201, qcRes.text);

      // Customer-charged reprint stays draft with selling price preserved
      const custReprint = await admin.request('POST', `/api/printing/jobs/${jobId}/reprint`, {
        body: { reprintReason: 'Customer requested extra batch', chargeType: 'customer_charged', manualSellingPrice: 250, copies: 50 },
      });
      assert.equal(custReprint.status, 201, custReprint.text);
      assert.equal(custReprint.json.job.status, 'draft');
      assert.equal(Number(custReprint.json.job.manualSellingPrice), 250);

      // Excess finished-goods cost beyond available WIP blocked
      const fgBad = await admin.request('POST', `/api/printing/jobs/${jobId}/complete-stock`, {
        body: { finishedItemId: stationeryId, quantity: 10, totalCost: 999999 },
      });
      assert.equal(fgBad.status, 409, fgBad.text);
      assert.equal(fgBad.json.code, 'COST_EXCEEDS_AVAILABLE_WIP');

      return 'All production stage, stock_balances, waste, reprint & WIP guards verified';
    });

    // 8. Delivery cancellation rolls back printing_jobs.delivered_qty; delivery dispute workflow
    await runTest('8. Delivery cancel rollback & delivery disputes', async () => {
      const dnRes = await admin.request('POST', '/api/printing/deliveries', {
        body: { jobId, quantityDispatched: 100, dispatchDate: '2026-11-14', recipientName: 'Ctrl Receiver' },
      });
      assert.equal(dnRes.status, 201, dnRes.text);
      dnId = Number(dnRes.json.deliveryNote.id);

      // Create dispute (reject over-qty first)
      const dnDetail = await admin.request('GET', `/api/delivery/notes/${dnId}`);
      const dnLineId = Number(dnDetail.json.deliveryNote.lines[0].id);
      const badDisp = await admin.request('POST', `/api/delivery/notes/${dnId}/disputes`, {
        body: { deliveryNoteLineId: dnLineId, disputeType: 'short_delivery', affectedQty: 150, reason: 'Too high' },
      });
      assert.equal(badDisp.status, 409, badDisp.text);

      const dispRes = await admin.request('POST', `/api/delivery/notes/${dnId}/disputes`, {
        body: { deliveryNoteLineId: dnLineId, disputeType: 'short_delivery', affectedQty: 5, reason: '5 booklets missing' },
      });
      assert.equal(dispRes.status, 201, dispRes.text);
      const dispId = Number(dispRes.json.dispute.id);

      const resolveRes = await admin.request('PATCH', `/api/delivery/disputes/${dispId}`, {
        body: { status: 'resolved', resolutionNote: 'Replacement scheduled' },
      });
      assert.equal(resolveRes.status, 200, resolveRes.text);
      assert.equal(resolveRes.json.dispute.status, 'resolved');

      // Cancel un-invoiced delivery note -> printing_jobs.delivered_qty must revert to 0 and status to 'ready'
      const cancelRes = await admin.request('POST', `/api/delivery/notes/${dnId}/cancel`, {
        body: { reason: 'Wrong truck dispatch' },
      });
      assert.equal(cancelRes.status, 200, cancelRes.text);

      const jCheck = await db.withCompanyDb(companyId, async tx =>
        tx.query<any>(`SELECT delivered_qty::text, status FROM printing_jobs WHERE company_id=$1 AND id=$2`, [companyId, jobId])
      );
      assert.equal(d4(jCheck.rows[0].delivered_qty), 0n);
      assert.equal(jCheck.rows[0].status, 'ready');
      return `dispute ${dispId} resolved; DN ${dnId} cancelled & job reverted to ready/0`;
    });

    // 9. ProductionManager blocked from inventory:approve_valuation
    await runTest('9. ProductionManager cannot approve valuation/landed cost', async () => {
      const lotsRes = await admin.request('GET', `/api/inventory/lots?itemId=${paperId}`);
      const lotId = Number(lotsRes.json.lots[0].id);
      const forbidden = await production.request('POST', `/api/inventory/lots/${lotId}/landed-cost`, {
        body: { amount: 10, adjustmentType: 'freight', reason: 'Attempted self-approve' },
      });
      assert.equal(forbidden.status, 403, forbidden.text);
      return 'ProductionManager received 403 on landed-cost approval';
    });

    // 10. Operational control summary report reconciles & returns real counts
    await runTest('10. Operational control summary report', async () => {
      const res = await admin.request('GET', '/api/reports/operational-control-summary?startDate=2026-01-01&endDate=2026-12-31');
      assert.equal(res.status, 200, res.text);
      const r = res.json.report;
      // OB-2026 now includes RM-TONER-K (12800.0000), eliminating the opening gap.
      // Only INV-PEP-1001's unbacked 2150.0000 GL 1200 credit (no invoice_lines / inventory_movements) remains.
      // All operational transactions executed in this suite must introduce 0.0000 variance.
      assert.equal(r.inventory.difference, '2150.0000', `Unexpected inventory-to-GL delta: fifo=${r.inventory.stockValueFifo} gl=${r.inventory.generalLedgerInventory} diff=${r.inventory.difference}`);
      assert.equal(r.purchasing.partiallyReceivedPoCount, 1);
      assert.equal(r.production.customerChargedReprintCount, 1);
      assert.equal(r.delivery.openDisputeCount, 0);
      return `FIFO=${r.inventory.stockValueFifo} GL=${r.inventory.generalLedgerInventory} diff=${r.inventory.difference} (0.0000 operational drift; OB-2026 balanced)`;
    });

    // 11. Global invariants
    await runTest('11. All journals balanced & location balances reconciled', async () => {
      const check = await db.withCompanyDb(companyId, async tx => {
        const unbal = await tx.query<any>(
          `SELECT jl.transaction_id, SUM(jl.debit - jl.credit)::text AS diff
             FROM journal_lines jl
            WHERE jl.company_id = $1
            GROUP BY jl.transaction_id
           HAVING SUM(jl.debit - jl.credit) <> 0`,
          [companyId]
        );
        const mismatch = await tx.query<any>(
          `SELECT i.sku, i.on_hand::text, COALESCE(SUM(sb.qty),0)::text AS loc_sum
             FROM inventory_items i
             JOIN stock_balances sb ON sb.company_id = i.company_id AND sb.item_id = i.id AND COALESCE(sb.variant_id,0) = 0
            WHERE i.company_id = $1
            GROUP BY i.id, i.sku, i.on_hand
           HAVING i.on_hand <> COALESCE(SUM(sb.qty),0)`,
          [companyId]
        );
        return { unbal: unbal.rows, mismatch: mismatch.rows };
      });
      assert.equal(check.unbal.length, 0, `Unbalanced journals: ${JSON.stringify(check.unbal)}`);
      assert.equal(check.mismatch.length, 0, `Location balance mismatches: ${JSON.stringify(check.mismatch)}`);
      return '0 unbalanced journals, 0 location balance mismatches';
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await db.close();
    fs.rmSync(tmpAttachDir, { recursive: true, force: true });
  }

  const passed = results.filter(r => r.passed).length;
  const failed = results.filter(r => !r.passed).length;
  console.log(`\n=== Operational Controls Results: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
