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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-fulfilment-dup-'));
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
    await runTest('seed customer, raw materials, stationery, and printed product with BOM & variants', async () => {
      const login = await admin.req('POST', '/api/auth/login', {
        identifier: 'admin',
        password: 'PrintingAdmin#2026',
      });
      assert.equal(login.status, 200, login.text);
      companyId = login.json?.activeCompanyId || 1;

      const custRes = await admin.req('GET', '/api/customers');
      assert.equal(custRes.status, 200);
      customerId = Number(custRes.json.customers[0].id);

      const pRes = await admin.req('POST', '/api/inventory', {
        sku: `RM-PAPER-${Date.now()}`,
        name: 'A4 Bond 80gsm Paper',
        itemType: 'raw_material',
        purchaseUnit: 'Ream',
        usageUnit: 'Sheet',
        conversionFactor: 500,
        purchaseUnitCost: 15000,
        costBasis: 'purchase',
        onHand: 5000,
        paperSpec: {
          specCode: `PS-${Date.now()}`,
          name: 'A4 Bond 80gsm',
          sizeCode: 'A4',
          widthMm: 210,
          heightMm: 297,
          gsm: 80,
          finish: 'uncoated',
          grainDirection: 'long',
          sheetsPerReam: 500,
        },
      });
      assert.equal(pRes.status, 201, pRes.text);
      paperId = Number(pRes.json.item.id);

      // Attach a material specification to test raw_material duplication later
      await db.withCompanyDb(companyId, async tx => {
        await tx.query(
          `INSERT INTO material_specifications (
             company_id, inventory_item_id, material_category, yield_per_purchase_unit,
             coverage_basis_pct, compatible_models, color_channel
           ) VALUES ($1, $2, 'paper', 500, 5.0, 'All Laser Presses', 'N/A')`,
          [companyId, paperId]
        );
      });

      const tRes = await admin.req('POST', '/api/inventory', {
        sku: `RM-TONER-${Date.now()}`,
        name: 'Black Laser Toner',
        itemType: 'raw_material',
        purchaseUnit: 'Cartridge',
        usageUnit: 'Impression',
        conversionFactor: 10000,
        purchaseUnitCost: 50000,
        costBasis: 'purchase',
        onHand: 10000,
      });
      assert.equal(tRes.status, 201, tRes.text);
      tonerId = Number(tRes.json.item.id);

      const sRes = await admin.req('POST', '/api/inventory', {
        sku: `ST-PEN-${Date.now()}`,
        name: 'Bantley Pens Box',
        itemType: 'stationery',
        usageUnit: 'Box',
        conversionFactor: 1,
        unitCost: 13000,
        salesPrice: 25000,
        onHand: 40,
      });
      assert.equal(sRes.status, 201, sRes.text);
      stationeryId = Number(sRes.json.item.id);

      const bRes = await admin.req('POST', '/api/inventory', {
        sku: `PP-BOOK-${Date.now()}`,
        name: 'Scheme Pad Book',
        itemType: 'printed_product',
        usageUnit: 'Pad',
        unitCost: 4000,
        salesPrice: 9500,
        isTaxable: false,
      });
      assert.equal(bRes.status, 201, bRes.text);
      printedBookId = Number(bRes.json.item.id);

      const bomRes = await admin.req('PUT', `/api/inventory/${printedBookId}/bom`, {
        bomLines: [
          { rawMaterialItemId: paperId, quantityPerUnit: 50 },
          { rawMaterialItemId: tonerId, quantityPerUnit: 100 },
        ],
      });
      assert.equal(bomRes.status, 200, bomRes.text);

      const varRes = await admin.req('PUT', `/api/inventory/${printedBookId}/variants`, {
        variants: [
          {
            name: 'A4 Standard',
            sku: `PP-BOOK-A4-${Date.now()}`,
            unitCost: 4000,
            salesPrice: 9500,
            bomLines: [
              { rawMaterialItemId: paperId, quantityPerUnit: 50 },
              { rawMaterialItemId: tonerId, quantityPerUnit: 100 },
            ],
          },
          {
            name: 'A3 Heavy',
            sku: `PP-BOOK-A3-${Date.now()}`,
            unitCost: 6500,
            salesPrice: 14500,
            bomLines: [
              { rawMaterialItemId: paperId, quantityPerUnit: 80 },
              { rawMaterialItemId: tonerId, quantityPerUnit: 160 },
            ],
          },
        ],
      });
      assert.equal(varRes.status, 200, varRes.text);

      return `paper=${paperId}, toner=${tonerId}, stationery=${stationeryId}, printed=${printedBookId}`;
    });

    await runTest('1. Quote convert-and-complete finishes SO + Invoice + DN + WO + Job in one step', async () => {
      const qCreate = await admin.req('POST', '/api/quotes', {
        customerId,
        title: 'Mixed Stationery & Print Sale',
        validUntil: '2027-01-31',
        taxRate: 0,
        lines: [
          {
            description: 'Bantley Pens Box',
            itemId: stationeryId,
            quantity: 3,
            rate: 25000,
            taxable: false,
          },
          {
            description: 'Scheme Pad Book',
            itemId: printedBookId,
            quantity: 2,
            rate: 9500,
            taxable: false,
          },
        ],
      });
      assert.equal(qCreate.status, 201, qCreate.text);
      const quoteId = Number(qCreate.json.quote.id);

      const sendRes = await admin.req('POST', `/api/quotes/${quoteId}/status`, { status: 'sent' });
      assert.equal(sendRes.status, 200, sendRes.text);

      // Single-step Convert & Complete directly from 'sent' quote
      const completeRes = await admin.req('POST', `/api/quotes/${quoteId}/convert-and-complete`, {});
      assert.equal(completeRes.status, 201, completeRes.text);

      const { quote, salesOrder, invoice, deliveryNote } = completeRes.json;
      const quoteRow = quote?.quote ?? quote;
      assert.equal(quoteRow.status, 'converted_to_sales_order');
      assert.ok(salesOrder?.id, 'Expected salesOrder');
      assert.equal(salesOrder.status, 'fulfilled');
      assert.ok(invoice?.id, 'Expected invoice');
      assert.ok(deliveryNote?.id, 'Expected deliveryNote');
      assert.equal(deliveryNote.status, 'prepared');

      // Inspect SO workspace
      const wsRes = await admin.req('GET', `/api/sales-orders/${salesOrder.id}/workspace`);
      assert.equal(wsRes.status, 200, wsRes.text);
      const ws1 = wsRes.json.workspace;
      assert.equal(ws1.salesOrder.status, 'fulfilled');
      assert.equal(ws1.salesOrder.fulfilmentStatus, 'fulfilled');
      assert.equal(ws1.salesOrder.invoicingStatus, 'invoiced');
      assert.equal(ws1.permissions.canCompleteFulfilment, false);
      assert.ok(Array.isArray(ws1.workOrders) && ws1.workOrders.length >= 1, 'Expected linked work order');
      for (const wo of ws1.workOrders) {
        assert.equal(wo.status, 'delivered');
      }

      // Verify stationery stock was deducted exactly once (40 - 3 = 37) with 0 reserved
      const stCheck = await admin.req('GET', `/api/inventory/${stationeryId}`);
      assert.equal(stCheck.status, 200);
      assert.equal(Number(stCheck.json.item.on_hand), 37);
      assert.equal(Number(stCheck.json.item.reserved_qty), 0);

      // Verify printing jobs are completed and consistent
      const jobsCheck = await db.withCompanyDb(companyId, tx =>
        tx.query<any>(
          `SELECT status, ordered_qty::float8, produced_good_qty::float8, qc_approved_qty::float8, delivered_qty::float8
             FROM printing_jobs WHERE company_id = $1 AND sales_estimate_id = $2`,
          [companyId, quoteId]
        )
      );
      assert.ok(jobsCheck.rows.length >= 1);
      for (const j of jobsCheck.rows) {
        assert.equal(j.status, 'completed');
        assert.equal(j.delivered_qty, j.ordered_qty);
        assert.equal(j.qc_approved_qty, j.ordered_qty);
      }

      return `SO=${salesOrder.salesOrderNumber}, INV=${invoice.invoiceNumber}, DN=${deliveryNote.deliveryNumber}`;
    });

    await runTest('2. Complete fulfilment on already-invoiced confirmed SO (SO-1002 scenario) without double stock deduction', async () => {
      const qCreate = await admin.req('POST', '/api/quotes', {
        customerId,
        title: 'Mixed Order Invoiced Before Fulfilment',
        validUntil: '2027-01-31',
        taxRate: 0,
        lines: [
          {
            description: 'Bantley Pens Box',
            itemId: stationeryId,
            quantity: 2,
            rate: 25000,
            taxable: false,
          },
          {
            description: 'Scheme Pad Book',
            itemId: printedBookId,
            quantity: 1,
            rate: 9500,
            taxable: false,
          },
        ],
      });
      assert.equal(qCreate.status, 201, qCreate.text);
      const quoteId = Number(qCreate.json.quote.id);

      await admin.req('POST', `/api/quotes/${quoteId}/status`, { status: 'sent' });
      await admin.req('POST', `/api/quotes/${quoteId}/status`, { status: 'accepted' });

      const soConv = await admin.req('POST', `/api/estimates/${quoteId}/convert-to-sales-order`, {});
      assert.equal(soConv.status, 201, soConv.text);
      const soId = Number(soConv.json.salesOrder.id);

      // Convert to Invoice fulfils SO & keeps DN in Prepared status until Dispatch -> POD
      const invRes = await admin.req('POST', `/api/sales-orders/${soId}/complete-and-invoice`, {});
      assert.equal(invRes.status, 201, invRes.text);
      assert.equal(invRes.json.salesOrder.status, 'fulfilled');
      assert.equal(invRes.json.deliveryNote.status, 'prepared');
      const dn2Id = Number(invRes.json.deliveryNote.id);

      // Stock is now 37 - 2 = 35 with reserved cleared to 0
      const beforeCompleteStock = await admin.req('GET', `/api/inventory/${stationeryId}`);
      assert.equal(Number(beforeCompleteStock.json.item.on_hand), 35);
      assert.equal(Number(beforeCompleteStock.json.item.reserved_qty), 0);

      // Dispatch -> POD on the Prepared DN without double stock deduction
      const disp2 = await admin.req('POST', `/api/delivery/notes/${dn2Id}/dispatch`, {});
      assert.equal(disp2.status, 200, disp2.text);
      const podSig2 =
        'data:image/png;base64,' +
        Buffer.from('89504e470d0a1a0a0000000d4948445200000040000000200806000000aa6971de' + '00'.repeat(90), 'hex').toString('base64');
      const pod2 = await admin.req('POST', `/api/delivery/notes/${dn2Id}/deliver`, {
        recipientName: 'Bursar',
        signatureDataUrl: podSig2,
        gps: { latitude: -13.9626, longitude: 33.7741, accuracyMeters: 10 },
      });
      assert.equal(pod2.status, 200, pod2.text);
      assert.equal(pod2.json.deliveryNote.status, 'delivered');

      const wsAfter = await admin.req('GET', `/api/sales-orders/${soId}/workspace`);
      const ws2 = wsAfter.json.workspace;
      assert.equal(ws2.salesOrder.status, 'fulfilled');
      assert.equal(ws2.salesOrder.fulfilmentStatus, 'fulfilled');
      assert.equal(ws2.salesOrder.invoicingStatus, 'invoiced');
      assert.equal(ws2.permissions.canCompleteFulfilment, false);
      assert.equal(Number(ws2.totals.outstandingQty), 0);

      // Critical: on_hand MUST still be 35 (not double-deducted to 33!) and reserved_qty cleared to 0
      const afterCompleteStock = await admin.req('GET', `/api/inventory/${stationeryId}`);
      assert.equal(Number(afterCompleteStock.json.item.on_hand), 35);
      assert.equal(Number(afterCompleteStock.json.item.reserved_qty), 0);

      // Idempotent replay on backend complete-fulfilment endpoint
      const replayRes = await admin.req('POST', `/api/sales-orders/${soId}/complete-fulfilment`, {});
      assert.equal(replayRes.status, 200, replayRes.text);
      assert.equal(replayRes.json.salesOrder.status, 'fulfilled');
      assert.equal(replayRes.json.alreadyFulfilled, true);

      return `SO #${soId} transitioned Confirmed -> Fulfilled with on_hand preserved at 35`;
    });

    await runTest('3. Duplicate printed_product item creates fresh SKU (not -COPY) preserving BOM & variant BOMs', async () => {
      const srcDetail = await admin.req('GET', `/api/inventory/${printedBookId}`);
      assert.equal(srcDetail.status, 200, srcDetail.text);
      const srcItem = srcDetail.json.item;
      const srcVariants = srcDetail.json.variants;

      const dupRes = await admin.req('POST', `/api/inventory/${printedBookId}/duplicate`, {
        name: 'Scheme Pad Book Revised Edition',
      });
      assert.equal(dupRes.status, 201, dupRes.text);
      const newItem = dupRes.json.item;
      assert.ok(newItem?.id && Number(newItem.id) !== printedBookId);
      assert.notEqual(newItem.sku, srcItem.sku);
      assert.ok(!String(newItem.sku).toUpperCase().includes('COPY'), `Unexpected COPY SKU: ${newItem.sku}`);
      assert.equal(newItem.name, 'Scheme Pad Book Revised Edition');
      assert.equal(Number(newItem.on_hand), 0);
      assert.equal(Number(newItem.reserved_qty), 0);
      assert.equal(newItem.barcode, null);
      assert.equal(Number(newItem.sales_price), Number(srcItem.sales_price));
      assert.equal(dupRes.json.copiedBomCount, 2);
      assert.equal(dupRes.json.copiedVariantCount, 2);
      assert.equal(dupRes.json.copiedVariantBomCount, 4);

      const newDetail = await admin.req('GET', `/api/inventory/${newItem.id}`);
      assert.equal(newDetail.status, 200, newDetail.text);
      assert.equal(newDetail.json.bom.length, 2);
      assert.equal(newDetail.json.variants.length, 2);

      // Verify variant SKUs are new & distinct from source variants, while names & variant BOMs match
      const srcVarSkus = new Set(srcVariants.map((v: any) => String(v.sku).toLowerCase()));
      for (const nv of newDetail.json.variants) {
        assert.ok(!srcVarSkus.has(String(nv.sku).toLowerCase()), `Variant SKU reused: ${nv.sku}`);
        assert.ok(!String(nv.sku).toUpperCase().includes('COPY'));
        assert.equal(Number(nv.on_hand), 0);
      }
      const a3New = newDetail.json.variants.find((v: any) => v.variant_name === 'A3 Heavy');
      assert.ok(a3New);
      assert.equal(a3New.bom.length, 2);
      assert.equal(Number(a3New.bom.find((b: any) => Number(b.raw_material_item_id) === paperId).quantity_per_unit), 80);

      // Reject explicitly reusing source SKU
      const badSku = await admin.req('POST', `/api/inventory/${printedBookId}/duplicate`, {
        sku: srcItem.sku,
      });
      assert.equal(badSku.status, 400);

      return `src=${srcItem.sku} -> new=${newItem.sku} (2 BOM lines, 2 variants, 4 variant BOM lines)`;
    });

    await runTest('4. Duplicate raw_material copies material_specifications & paper_spec_id with 0 stock', async () => {
      const dupRm = await admin.req('POST', `/api/inventory/${paperId}/duplicate`, {});
      assert.equal(dupRm.status, 201, dupRm.text);
      const newRm = dupRm.json.item;
      assert.notEqual(newRm.sku, dupRm.json.sourceSku);
      assert.equal(Number(newRm.on_hand), 0);
      assert.equal(Number(newRm.reserved_qty), 0);
      assert.equal(Number(newRm.sales_price), 0);
      assert.equal(Number(newRm.conversion_factor), 500);
      assert.ok(newRm.paper_spec_id, 'Expected paper_spec_id preserved');

      const specCheck = await db.withCompanyDb(companyId, tx =>
        tx.query<any>(
          `SELECT material_category, yield_per_purchase_unit::float8, compatible_models
             FROM material_specifications WHERE company_id = $1 AND inventory_item_id = $2`,
          [companyId, Number(newRm.id)]
        )
      );
      assert.equal(specCheck.rows.length, 1);
      assert.equal(specCheck.rows[0].material_category, 'paper');
      assert.equal(specCheck.rows[0].yield_per_purchase_unit, 500);

      return `raw_material duplicated cleanly as ${newRm.sku}`;
    });

    await runTest('5. Quote->SO stays In Progress; SO->Invoice creates Prepared DN, then POD completes to Fulfilled', async () => {
      // Create a BOM-less printed product too so we cover both BOM & BOM-less custom_print alongside stationery
      const noBomPrintRes = await admin.req('POST', '/api/inventory', {
        sku: `PP-NOBOM-${Date.now()}`,
        name: 'Custom Flyer Print',
        itemType: 'printed_product',
        usageUnit: 'Batch',
        unitCost: 1500,
        salesPrice: 4500,
        isTaxable: false,
      });
      assert.equal(noBomPrintRes.status, 201, noBomPrintRes.text);
      const noBomPrintId = Number(noBomPrintRes.json.item.id);

      const qCreate = await admin.req('POST', '/api/quotes', {
        customerId,
        title: 'Quote->SO vs Order->Invoice Verification',
        validUntil: '2027-01-31',
        taxRate: 0,
        lines: [
          { description: 'Bantley Pens Box', itemId: stationeryId, quantity: 2, rate: 25000, taxable: false },
          { description: 'Scheme Pad Book', itemId: printedBookId, quantity: 1, rate: 9500, taxable: false },
          { description: 'Custom Flyer Print', itemId: noBomPrintId, quantity: 1, rate: 4500, taxable: false },
        ],
      });
      assert.equal(qCreate.status, 201, qCreate.text);
      const quoteId = Number(qCreate.json.quote.id);

      await admin.req('POST', `/api/quotes/${quoteId}/status`, { status: 'sent' });
      await admin.req('POST', `/api/quotes/${quoteId}/status`, { status: 'accepted' });

      // Step A: Converting Quotation -> Sales Order MUST NOT complete fulfilment or create an invoice
      const convRes = await admin.req('POST', `/api/estimates/${quoteId}/convert-to-sales-order`, {});
      assert.equal(convRes.status, 201, convRes.text);
      const soId = Number(convRes.json.salesOrder.id);
      assert.equal(convRes.json.salesOrder.status, 'draft');

      const wsDraft = (await admin.req('GET', `/api/sales-orders/${soId}/workspace`)).json.workspace;
      assert.equal(wsDraft.salesOrder.fulfilmentStatus, 'unfulfilled');
      assert.equal(wsDraft.salesOrder.invoicingStatus, 'uninvoiced');
      assert.equal(Number(wsDraft.totals.deliveredQty), 0);
      assert.equal(wsDraft.invoices.length, 0);
      assert.equal(wsDraft.deliveryNotes.length, 0);

      // Confirm SO -> still In Progress, uninvoiced, 0 delivered (stationery reserved, printed in production)
      const confRes = await admin.req('POST', `/api/sales-orders/${soId}/confirm`, {});
      assert.equal(confRes.status, 200, confRes.text);
      const wsConfirmed = (await admin.req('GET', `/api/sales-orders/${soId}/workspace`)).json.workspace;
      assert.equal(wsConfirmed.salesOrder.status, 'confirmed');
      assert.equal(wsConfirmed.salesOrder.fulfilmentStatus, 'in_progress');
      assert.equal(wsConfirmed.salesOrder.invoicingStatus, 'uninvoiced');
      assert.equal(Number(wsConfirmed.totals.deliveredQty), 0);
      assert.equal(Number(wsConfirmed.totals.reservedQty), 2);
      assert.equal(Number(wsConfirmed.totals.inProductionQty), 2);

      // Step B: Converting Sales Order -> Invoice fulfils SO while keeping generated DN Prepared for POD
      const orderToInvRes = await admin.req('POST', `/api/sales-orders/${soId}/complete-and-invoice`, {});
      assert.equal(orderToInvRes.status, 201, orderToInvRes.text);
      assert.equal(orderToInvRes.json.salesOrder.status, 'fulfilled');
      assert.equal(orderToInvRes.json.deliveryNote.status, 'prepared');
      assert.ok(orderToInvRes.json.invoice.id > 0);
      const dnId = Number(orderToInvRes.json.deliveryNote.id);

      // Stationery on_hand: was 35 before this test, 2 deducted -> 33 immediately
      const stAfterInv = await admin.req('GET', `/api/inventory/${stationeryId}`);
      assert.equal(Number(stAfterInv.json.item.on_hand), 33);

      // Immediately after Convert to Invoice (while DN is still Prepared), SO must already show Fulfilled
      const wsAfterInv = (await admin.req('GET', `/api/sales-orders/${soId}/workspace`)).json.workspace;
      assert.equal(wsAfterInv.salesOrder.status, 'fulfilled');
      assert.equal(wsAfterInv.salesOrder.fulfilmentStatus, 'fulfilled');
      assert.equal(wsAfterInv.salesOrder.invoicingStatus, 'invoiced');
      assert.equal(Number(wsAfterInv.totals.deliveredQty), Number(wsAfterInv.totals.orderedQty));
      assert.equal(Number(wsAfterInv.totals.outstandingQty), 0);
      assert.equal(Number(wsAfterInv.totals.reservedQty), 0);
      assert.equal(Number(wsAfterInv.totals.inProductionQty), 0);
      assert.equal(wsAfterInv.permissions.canCompleteFulfilment, false);
      assert.equal(wsAfterInv.permissions.canInvoice, false);
      assert.equal(wsAfterInv.deliveryNotes[0].status, 'prepared');

      // Step C: Complete the POD workflow on the Prepared Delivery Note (Dispatch -> Deliver)
      const dispatchRes = await admin.req('POST', `/api/delivery/notes/${dnId}/dispatch`, {
        driverName: 'Mwila Banda',
        vehicleReg: 'BAZ 4021',
      });
      assert.equal(dispatchRes.status, 200, dispatchRes.text);
      assert.equal(dispatchRes.json.deliveryNote.status, 'in_transit');

      const testSig =
        'data:image/png;base64,' +
        Buffer.from('89504e470d0a1a0a0000000d4948445200000040000000200806000000aa6971de' + '00'.repeat(90), 'hex').toString('base64');
      const podRes = await admin.req('POST', `/api/delivery/notes/${dnId}/deliver`, {
        recipientName: 'Sarah',
        signatureDataUrl: testSig,
        gps: { latitude: -13.9626, longitude: 33.7741, accuracyMeters: 10 },
      });
      assert.equal(podRes.status, 200, podRes.text);
      assert.equal(podRes.json.deliveryNote.status, 'delivered');

      const wsFinal = (await admin.req('GET', `/api/sales-orders/${soId}/workspace`)).json.workspace;
      assert.equal(wsFinal.salesOrder.status, 'fulfilled');
      assert.equal(wsFinal.salesOrder.fulfilmentStatus, 'fulfilled');
      assert.equal(wsFinal.salesOrder.invoicingStatus, 'invoiced');
      assert.equal(Number(wsFinal.totals.deliveredQty), Number(wsFinal.totals.orderedQty));
      assert.equal(Number(wsFinal.totals.outstandingQty), 0);
      assert.equal(Number(wsFinal.totals.reservedQty), 0);
      assert.equal(Number(wsFinal.totals.inProductionQty), 0);
      assert.equal(wsFinal.permissions.canCompleteFulfilment, false);
      assert.equal(wsFinal.permissions.canInvoice, false);
      for (const l of wsFinal.lines) {
        assert.equal(l.status, 'delivered');
        assert.equal(Number(l.qtyDelivered), Number(l.quantity));
        assert.equal(Number(l.qtyInvoiced), Number(l.quantity));
      }
      for (const wo of wsFinal.workOrders) {
        assert.equal(wo.status, 'delivered');
      }

      // Critical: POD delivery must NOT double-deduct stock (must still be 33 with 0 reserved)
      const stAfterPod = await admin.req('GET', `/api/inventory/${stationeryId}`);
      assert.equal(Number(stAfterPod.json.item.on_hand), 33);
      assert.equal(Number(stAfterPod.json.item.reserved_qty), 0);

      return `Quote->SO stayed In Progress, SO #${soId}->Invoice created Prepared DN #${dnId}, POD fulfilled 4/4 qty`;
    });

    await runTest('6. Quote accepted -> Convert to SO -> Confirm -> Convert to Invoice immediately marks Fulfilled, and migration 0138 heals legacy stuck orders', async () => {
      // Exact workflow reported: Quote accepted -> Convert to Sales Order -> Confirm Order -> Convert to Invoice
      const qCreate = await admin.req('POST', '/api/quotes', {
        customerId,
        title: 'Custom Print 8 Units Workflow',
        validUntil: '2027-01-31',
        taxRate: 0,
        lines: [
          {
            description: 'Custom Printed Booklets',
            itemId: printedBookId,
            quantity: 8,
            rate: 9500,
            taxable: false,
          },
        ],
      });
      assert.equal(qCreate.status, 201, qCreate.text);
      const quoteId = Number(qCreate.json.quote.id);

      assert.equal((await admin.req('POST', `/api/quotes/${quoteId}/status`, { status: 'sent' })).status, 200);
      assert.equal((await admin.req('POST', `/api/quotes/${quoteId}/status`, { status: 'accepted' })).status, 200);

      const convRes = await admin.req('POST', `/api/estimates/${quoteId}/convert-to-sales-order`, {});
      assert.equal(convRes.status, 201, convRes.text);
      const soId = Number(convRes.json.salesOrder.id);

      const confRes = await admin.req('POST', `/api/sales-orders/${soId}/confirm`, {});
      assert.equal(confRes.status, 200, confRes.text);
      const wsConfirm = (await admin.req('GET', `/api/sales-orders/${soId}/workspace`)).json.workspace;
      assert.equal(wsConfirm.salesOrder.fulfilmentStatus, 'in_progress');
      assert.equal(Number(wsConfirm.totals.inProductionQty), 8);

      const invRes = await admin.req('POST', `/api/sales-orders/${soId}/complete-and-invoice`, {});
      assert.equal(invRes.status, 201, invRes.text);
      assert.equal(invRes.json.salesOrder.status, 'fulfilled');
      assert.equal(invRes.json.deliveryNote.status, 'prepared');

      const wsNow = (await admin.req('GET', `/api/sales-orders/${soId}/workspace`)).json.workspace;
      assert.equal(wsNow.salesOrder.status, 'fulfilled');
      assert.equal(wsNow.salesOrder.fulfilmentStatus, 'fulfilled');
      assert.equal(wsNow.salesOrder.invoicingStatus, 'invoiced');
      assert.equal(Number(wsNow.totals.deliveredQty), 8);
      assert.equal(Number(wsNow.totals.inProductionQty), 0);
      assert.equal(Number(wsNow.totals.outstandingQty), 0);
      assert.equal(wsNow.permissions.canCompleteFulfilment, false);

      const listRes = await admin.req('GET', '/api/sales-orders');
      assert.equal(listRes.status, 200);
      const row = listRes.json.salesOrders.find((r: any) => Number(r.id) === soId);
      assert.equal(row.status, 'fulfilled');
      assert.equal(row.fulfilment_status, 'fulfilled');
      assert.equal(row.invoicing_status, 'invoiced');

      // Also verify migration 0138 heals a pre-existing SO-1068-style record without touching unrelated orders
      const healSql = fs.readFileSync(
        path.resolve(process.cwd(), 'db', 'migrations', '0138_heal_invoiced_so_fulfilment.up.sql'),
        'utf8'
      );

      // Simulate SO-1068 stuck state on soId AND create an unrelated confirmed un-invoiced SO
      const qOther = await admin.req('POST', '/api/quotes', {
        customerId,
        title: 'Legitimate In-Progress SO',
        validUntil: '2027-01-31',
        taxRate: 0,
        lines: [{ description: 'Custom Flyer', quantity: 5, rate: 1000, taxable: false }],
      });
      const qOtherId = Number(qOther.json.quote.id);
      await admin.req('POST', `/api/quotes/${qOtherId}/status`, { status: 'sent' });
      await admin.req('POST', `/api/quotes/${qOtherId}/status`, { status: 'accepted' });
      const soOtherId = Number((await admin.req('POST', `/api/estimates/${qOtherId}/convert-to-sales-order`, {})).json.salesOrder.id);
      await admin.req('POST', `/api/sales-orders/${soOtherId}/confirm`, {});

      await db.withSystemDb(async tx => {
        await tx.query(
          `UPDATE sales_orders SET status = 'confirmed' WHERE company_id = $1 AND id = $2`,
          [companyId, soId]
        );
        await tx.query(
          `UPDATE sales_order_lines
              SET qty_delivered = 0, qty_in_production = 8, status = 'in_production'
            WHERE company_id = $1 AND sales_order_id = $2`,
          [companyId, soId]
        );
        await tx.query(
          `UPDATE work_orders
              SET quantity_completed = 0, quantity_delivered = 0, status = 'pending'
            WHERE company_id = $1 AND sales_order_id = $2`,
          [companyId, soId]
        );
        await tx.exec(healSql);
      });

      const wsHealed = (await admin.req('GET', `/api/sales-orders/${soId}/workspace`)).json.workspace;
      assert.equal(wsHealed.salesOrder.status, 'fulfilled');
      assert.equal(wsHealed.salesOrder.fulfilmentStatus, 'fulfilled');
      assert.equal(Number(wsHealed.totals.deliveredQty), 8);
      assert.equal(Number(wsHealed.totals.inProductionQty), 0);
      assert.equal(wsHealed.deliveryNotes[0].status, 'prepared');
      assert.equal(wsHealed.workOrders[0].status, 'delivered');

      const wsUntouched = (await admin.req('GET', `/api/sales-orders/${soOtherId}/workspace`)).json.workspace;
      assert.equal(wsUntouched.salesOrder.status, 'confirmed');
      assert.equal(wsUntouched.salesOrder.fulfilmentStatus, 'in_progress');
      assert.equal(Number(wsUntouched.totals.deliveredQty), 0);

      return `Quote->SO->Confirm->Invoice immediately Fulfilled (8/8), and 0138 healed stuck SO #${soId} cleanly`;
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await db.close?.();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main()
  .then(() => {
    console.log('ALL TESTS PASSED');
    process.exit(0);
  })
  .catch(err => {
    console.error(err);
    process.exit(1);
  });
