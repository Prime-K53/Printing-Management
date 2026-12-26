/**
 * Integration tests covering:
 *  1) Printed Product Per-Variant BOMs (e.g., 20-page / 30-page / 50-page editions)
 *     - Distinct BOM component quantities per variant with shared materials (paper, toner, cover, staples, binding tape)
 *     - Rolled-up unit costs per variant without overwriting manual selling prices
 *     - Dynamic cost recalculation when raw material costs change
 *     - Preservation of variant BOMs when replacing parent base BOM or updating variants with IDs
 *     - Authoritative BOM consumption & COGS for Quotes -> Invoices and Estimates -> Sales Orders -> Complete & Invoice, plus POS checkout
 *  2) Stationery Bulk Purchase -> Retail Unit Conversion
 *     - Bulk purchaseUnit / conversionFactor / purchaseUnitCost -> retail usageUnit / unitCost
 *     - PO in bulk purchase unit & Goods Receipt conversion to retail units + FIFO lot valuation
 *     - Stock adjustments in both purchase unit and retail inventory unit
 *     - Retail sales (Invoice & POS) deducting retail units and posting accurate FIFO COGS
 *     - BI stock valuation consistency
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-variant-stationery-'));
  const cfg = { ...loadServerConfig(), nodeEnv: 'test', isProduction: false, attachmentsDir: tmpDir };
  const db = await createServerDatabase(cfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);

  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  async function req(method: string, pathname: string, body?: unknown, cookie = '') {
    const res = await fetch(`${base}${pathname}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    const sc = res.headers.get('set-cookie');
    const nextCookie = sc ? sc.split(';')[0] : cookie;
    return { status: res.status, json, text, cookie: nextCookie || cookie };
  }

  const results: Array<{ name: string; detail: string }> = [];
  async function runCase(name: string, fn: () => Promise<string>) {
    const detail = await fn();
    results.push({ name, detail });
    console.log(`  [PASS] ${name} — ${detail}`);
  }

  try {
    const login = await req('POST', '/api/auth/login', {
      identifier: 'admin',
      password: 'PrintingAdmin#2026',
    });
    assert.equal(login.status, 200, login.text);
    const cookie = login.cookie;

    const vendorRes = await req(
      'POST',
      '/api/vendors',
      { name: 'Chililabombwe Paper & Stationery', companyName: 'Chililabombwe Paper & Stationery Ltd', terms: 'Net 30' },
      cookie
    );
    assert.equal(vendorRes.status, 201, vendorRes.text);
    const vendorId = Number(vendorRes.json.vendor.id);

    const vbCompanyId = Number(login.json?.activeCompanyId || 1);
    const { districtId: vbDistrictId, zoneId: vbZoneId } = await db.withCompanyDb(vbCompanyId, async tx => {
      const d = await tx.query<{ id: number }>(
        `INSERT INTO school_districts (company_id, code, name, region)
         VALUES ($1, 'LLW-VB', 'Lilongwe VB', 'Central') RETURNING id`,
        [vbCompanyId]
      );
      const did = Number(d.rows[0].id);
      const z = await tx.query<{ id: number }>(
        `INSERT INTO school_zones (company_id, district_id, code, name)
         VALUES ($1, $2, 'LLW-VB-Z1', 'Lilongwe VB Zone') RETURNING id`,
        [vbCompanyId, did]
      );
      return { districtId: did, zoneId: Number(z.rows[0].id) };
    });

    const custRes = await req(
      'POST',
      '/api/customers',
      {
        name: 'Bursar',
        companyName: 'Northmead Secondary School',
        customerType: 'school',
        terms: 'Net 30',
        isTaxExempt: true,
        districtId: vbDistrictId,
        zoneId: vbZoneId,
      },
      cookie
    );
    assert.equal(custRes.status, 201, custRes.text);
    const customerId = Number(custRes.json.customer.id);

    // Raw materials needed across 20 / 30 / 50 page books:
    // 1. Paper: Ream (500 Sheets) @ 10,000 => 20.00 / Sheet
    // 2. Toner: Cartridge (1,000 Impressions) @ 5,000 => 5.00 / Impression
    // 3. Cover Page: Pack (100 Covers) @ 10,000 => 100.00 / Cover
    // 4. Staples: Box (100 Staples) @ 500 => 5.00 / Staple
    // 5. Binding Tape: Roll (50 Strips) @ 1,000 => 20.00 / Strip
    const rawMaterials: Record<string, { id: number; poQty: number; poRate: number; expectedOnHand: number; expectedUnitCost: number }> = {};

    async function seedRawMaterial(spec: {
      sku: string;
      name: string;
      purchaseUnit: string;
      usageUnit: string;
      cf: number;
      purchaseCost: number;
      poQty: number;
      expectedUnitCost: number;
    }) {
      const cRes = await req(
        'POST',
        '/api/inventory',
        {
          sku: spec.sku,
          name: spec.name,
          itemType: 'raw_material',
          purchaseUnit: spec.purchaseUnit,
          usageUnit: spec.usageUnit,
          conversionFactor: spec.cf,
          purchaseUnitCost: spec.purchaseCost,
          costBasis: 'purchase',
          onHand: 0,
        },
        cookie
      );
      assert.equal(cRes.status, 201, cRes.text);
      const id = Number(cRes.json.item.id);
      const poRes = await req(
        'POST',
        '/api/purchase-orders',
        {
          vendorId,
          poDate: '2026-11-01',
          lines: [{ itemId: id, description: spec.name, quantity: spec.poQty, rate: spec.purchaseCost }],
        },
        cookie
      );
      assert.equal(poRes.status, 201, poRes.text);
      const grRes = await req(
        'POST',
        '/api/goods-receipts',
        { purchaseOrderId: poRes.json.purchaseOrder.id, receiptDate: '2026-11-01' },
        cookie
      );
      assert.equal(grRes.status, 201, grRes.text);
      rawMaterials[spec.sku] = {
        id,
        poQty: spec.poQty,
        poRate: spec.purchaseCost,
        expectedOnHand: spec.poQty * spec.cf,
        expectedUnitCost: spec.expectedUnitCost,
      };
      return id;
    }

    const paperId = await seedRawMaterial({
      sku: 'RM-VBOM-PAPER',
      name: 'Book Inner Paper A4',
      purchaseUnit: 'Ream',
      usageUnit: 'Sheet',
      cf: 500,
      purchaseCost: 10000,
      poQty: 2, // 1,000 sheets
      expectedUnitCost: 20,
    });
    const tonerId = await seedRawMaterial({
      sku: 'RM-VBOM-TONER',
      name: 'Black Toner Cartridge',
      purchaseUnit: 'Cartridge',
      usageUnit: 'Impression',
      cf: 1000,
      purchaseCost: 5000,
      poQty: 2, // 2,000 impressions
      expectedUnitCost: 5,
    });
    const coverId = await seedRawMaterial({
      sku: 'RM-VBOM-COVER',
      name: 'Glossy Cover Stock',
      purchaseUnit: 'Pack',
      usageUnit: 'Cover',
      cf: 100,
      purchaseCost: 10000,
      poQty: 2, // 200 covers
      expectedUnitCost: 100,
    });
    const stapleId = await seedRawMaterial({
      sku: 'RM-VBOM-STAPLE',
      name: 'Binding Staples',
      purchaseUnit: 'Box',
      usageUnit: 'Staple',
      cf: 100,
      purchaseCost: 500,
      poQty: 5, // 500 staples
      expectedUnitCost: 5,
    });
    const tapeId = await seedRawMaterial({
      sku: 'RM-VBOM-TAPE',
      name: 'Spine Binding Tape',
      purchaseUnit: 'Roll',
      usageUnit: 'Strip',
      cf: 50,
      purchaseCost: 1000,
      poQty: 4, // 200 strips
      expectedUnitCost: 20,
    });

    let bookId = 0;
    let v20Id = 0;
    let v30Id = 0;
    let v50Id = 0;

    // -----------------------------------------------------------------------
    // CASE 1: Printed Product with 20 / 30 / 50 page variants & custom BOMs
    // -----------------------------------------------------------------------
    await runCase('Suite 1A: Create printed product with 20 / 30 / 50 page variant BOMs & verify read APIs', async () => {
      // Expected costs:
      // 20 Pages: 10*20 + 20*5 + 1*100 + 2*5 + 1*20 = 200 + 100 + 100 + 10 + 20 = 430
      // 30 Pages: 15*20 + 30*5 + 1*100 + 2*5 + 1*20 = 300 + 150 + 100 + 10 + 20 = 580
      // 50 Pages: 25*20 + 50*5 + 1*100 + 3*5 + 1*20 = 500 + 250 + 100 + 15 + 20 = 885
      const createBook = await req(
        'POST',
        '/api/inventory',
        {
          sku: 'PRT-BOOK-VAR',
          name: 'School Revision Workbook',
          itemType: 'printed_product',
          usageUnit: 'Book',
          salesPrice: 1500,
          isTaxable: false,
          bomLines: [
            // Base fallback BOM (intentionally distinct so we prove variant BOMs override & don't double-count)
            { rawMaterialItemId: paperId, quantityPerUnit: 5, notes: 'Base fallback sheet' },
          ],
          variants: [
            {
              sku: 'PRT-BOOK-20P',
              name: '20 Pages',
              salesPrice: 1500,
              bomLines: [
                { rawMaterialItemId: paperId, quantityPerUnit: 10, notes: '10 sheets' },
                { rawMaterialItemId: tonerId, quantityPerUnit: 20, notes: '20 duplex impressions' },
                { rawMaterialItemId: coverId, quantityPerUnit: 1, notes: 'Front/back cover' },
                { rawMaterialItemId: stapleId, quantityPerUnit: 2, notes: '2 wire staples' },
                { rawMaterialItemId: tapeId, quantityPerUnit: 1, notes: '1 spine tape strip' },
              ],
            },
            {
              sku: 'PRT-BOOK-30P',
              name: '30 Pages',
              salesPrice: 2000,
              bomLines: [
                { rawMaterialItemId: paperId, quantityPerUnit: 15, notes: '15 sheets' },
                { rawMaterialItemId: tonerId, quantityPerUnit: 30, notes: '30 duplex impressions' },
                { rawMaterialItemId: coverId, quantityPerUnit: 1, notes: 'Front/back cover' },
                { rawMaterialItemId: stapleId, quantityPerUnit: 2, notes: '2 wire staples' },
                { rawMaterialItemId: tapeId, quantityPerUnit: 1, notes: '1 spine tape strip' },
              ],
            },
            {
              sku: 'PRT-BOOK-50P',
              name: '50 Pages',
              salesPrice: 3000,
              bomLines: [
                { rawMaterialItemId: paperId, quantityPerUnit: 25, notes: '25 sheets' },
                { rawMaterialItemId: tonerId, quantityPerUnit: 50, notes: '50 duplex impressions' },
                { rawMaterialItemId: coverId, quantityPerUnit: 1, notes: 'Front/back cover' },
                { rawMaterialItemId: stapleId, quantityPerUnit: 3, notes: '3 heavy staples' },
                { rawMaterialItemId: tapeId, quantityPerUnit: 1, notes: '1 spine tape strip' },
              ],
            },
          ],
        },
        cookie
      );
      assert.equal(createBook.status, 201, createBook.text);
      bookId = Number(createBook.json.item.id);

      const detail = await req('GET', `/api/inventory/${bookId}`, undefined, cookie);
      assert.equal(detail.status, 200, detail.text);
      assert.equal(detail.json.variants.length, 3);

      const bySku = new Map<string, any>(detail.json.variants.map((v: any) => [v.sku, v]));
      const v20 = bySku.get('PRT-BOOK-20P');
      const v30 = bySku.get('PRT-BOOK-30P');
      const v50 = bySku.get('PRT-BOOK-50P');
      assert.ok(v20 && v30 && v50);
      v20Id = Number(v20.id);
      v30Id = Number(v30.id);
      v50Id = Number(v50.id);

      assert.equal(Number(v20.unit_cost), 430);
      assert.equal(Number(v20.sales_price), 1500);
      assert.equal(Number(v20.bom_component_count), 5);

      assert.equal(Number(v30.unit_cost), 580);
      assert.equal(Number(v30.sales_price), 2000);
      assert.equal(Number(v30.bom_component_count), 5);

      assert.equal(Number(v50.unit_cost), 885);
      assert.equal(Number(v50.sales_price), 3000);
      assert.equal(Number(v50.bom_component_count), 5);

      // Workspace read check
      const wsRes = await req('GET', `/api/inventory/${bookId}/workspace`, undefined, cookie);
      assert.equal(wsRes.status, 200, wsRes.text);
      const wsVariants = wsRes.json.workspace.variants;
      const wsV30 = wsVariants.find((v: any) => Number(v.id) === v30Id);
      assert.equal(Number(wsV30.bomUnitCost), 580);
      assert.equal(Number(wsV30.unitCost), 580);
      assert.equal(wsV30.bomLines.length, 5);

      // POS catalog check
      const posCat = await req('GET', '/api/pos/catalog', undefined, cookie);
      assert.equal(posCat.status, 200, posCat.text);
      const posBook = posCat.json.items.find((i: any) => Number(i.id) === bookId);
      assert.ok(posBook, 'Book should appear in POS catalog');
      assert.equal(posBook.variants.length, 3);
      assert.equal(Number(posBook.variants.find((v: any) => Number(v.id) === v50Id).unitCost), 885);

      // Variant BOM endpoint check
      const bom50 = await req('GET', `/api/inventory/${bookId}/bom?variantId=${v50Id}`, undefined, cookie);
      assert.equal(bom50.status, 200, bom50.text);
      assert.equal(Number(bom50.json.computedUnitCost), 885);
      assert.equal(bom50.json.components.length, 5);

      return '20p=K430, 30p=K580, 50p=K885 across detail, workspace, POS catalog & BOM endpoint';
    });

    // -----------------------------------------------------------------------
    // CASE 2: Variant BOM preservation & editing + raw material cost ripple
    // -----------------------------------------------------------------------
    await runCase('Suite 1B: Preserve variant BOMs on base/variant updates & ripple raw material cost change', async () => {
      // Replacing base BOM must NOT erase variant-specific BOM rows
      const updBase = await req(
        'PUT',
        `/api/inventory/${bookId}/bom`,
        { bomLines: [{ rawMaterialItemId: paperId, quantityPerUnit: 8, notes: 'Updated base fallback' }] },
        cookie
      );
      assert.equal(updBase.status, 200, updBase.text);

      // Updating variant metadata via PUT /variants preserving IDs must keep existing variant BOMs
      const updVars = await req(
        'PUT',
        `/api/inventory/${bookId}/variants`,
        {
          variants: [
            { id: v20Id, sku: 'PRT-BOOK-20P', name: '20 Pages Edition', salesPrice: 1500 },
            { id: v30Id, sku: 'PRT-BOOK-30P', name: '30 Pages Edition', salesPrice: 2000 },
            { id: v50Id, sku: 'PRT-BOOK-50P', name: '50 Pages Edition', salesPrice: 3000 },
          ],
        },
        cookie
      );
      assert.equal(updVars.status, 200, updVars.text);
      assert.equal(Number(updVars.json.variants.find((v: any) => v.id === v30Id).bomComponentCount), 5);
      assert.equal(Number(updVars.json.variants.find((v: any) => v.id === v30Id).unitCost), 580);

      // Edit only the 20-page variant BOM directly via PUT /inventory/:id/variants/:variantId/bom (add 2 extra sheets => +40 cost => 470)
      const editV20Bom = await req(
        'PUT',
        `/api/inventory/${bookId}/variants/${v20Id}/bom`,
        {
          bomLines: [
            { rawMaterialItemId: paperId, quantityPerUnit: 12, notes: '12 inner sheets' },
            { rawMaterialItemId: tonerId, quantityPerUnit: 20 },
            { rawMaterialItemId: coverId, quantityPerUnit: 1 },
            { rawMaterialItemId: stapleId, quantityPerUnit: 2 },
            { rawMaterialItemId: tapeId, quantityPerUnit: 1 },
          ],
        },
        cookie
      );
      assert.equal(editV20Bom.status, 200, editV20Bom.text);
      assert.equal(Number(editV20Bom.json.bomUnitCost), 470);

      // Verify selling prices untouched & raw material cost update (set paper purchaseUnitCost to K15,000 => K30/Sheet)
      // Since paper already has avg_cost = 20, receive a second lot & adjust stock, OR adjust avg_cost directly?
      // Wait: avg_cost is driven by weighted average on goods receipts (or stock on hand). Let's receive 2 Reams @ K20,000:
      // Total sheets = 1000 @ K20 (K20,000) + 1000 @ K40 (K40,000) => 2000 sheets total value K60,000 => avg_cost = K30.00/Sheet!
      const poHigh = await req(
        'POST',
        '/api/purchase-orders',
        {
          vendorId,
          poDate: '2026-11-02',
          lines: [{ itemId: paperId, description: 'Paper batch #2 @ K20,000', quantity: 2, rate: 20000 }],
        },
        cookie
      );
      assert.equal(poHigh.status, 201, poHigh.text);
      const grHigh = await req(
        'POST',
        '/api/goods-receipts',
        { purchaseOrderId: poHigh.json.purchaseOrder.id, receiptDate: '2026-11-02' },
        cookie
      );
      assert.equal(grHigh.status, 201, grHigh.text);

      // Now paper avg_cost = K30/Sheet (+K10/Sheet over K20).
      // Expected variant costs:
      // 20p (12 sheets): 470 + 12*10 = 590 (selling price STILL 1500)
      // 30p (15 sheets): 580 + 15*10 = 730 (selling price STILL 2000)
      // 50p (25 sheets): 885 + 25*10 = 1135 (selling price STILL 3000)
      const afterRipple = await req('GET', `/api/inventory/${bookId}`, undefined, cookie);
      assert.equal(afterRipple.status, 200, afterRipple.text);
      const mapAfter = new Map<number, any>(afterRipple.json.variants.map((v: any) => [Number(v.id), v]));
      assert.equal(Number(mapAfter.get(v20Id).unit_cost), 590);
      assert.equal(Number(mapAfter.get(v20Id).sales_price), 1500);
      assert.equal(Number(mapAfter.get(v30Id).unit_cost), 730);
      assert.equal(Number(mapAfter.get(v30Id).sales_price), 2000);
      assert.equal(Number(mapAfter.get(v50Id).unit_cost), 1135);
      assert.equal(Number(mapAfter.get(v50Id).sales_price), 3000);

      // Restore paper back to clean K20/sheet FIFO state? Actually, note FIFO vs avg_cost:
      // Let's keep note of FIFO lots for paper: 1,000 sheets @ K20, then 1,000 sheets @ K40!
      // When next consumption runs, FIFO consumes oldest lot (1,000 @ K20) first!
      return 'Variant BOMs preserved on base/variant updates; raw material receipt rippled 20p=K590, 30p=K730, 50p=K1135 with manual prices intact';
    });

    // -----------------------------------------------------------------------
    // CASE 3: Sell 30-page variant via Quote -> Invoice & 50-page via POS
    //         and verify ONLY that variant's BOM quantities are consumed
    // -----------------------------------------------------------------------
    await runCase('Suite 1C: Quote -> Invoice consumes ONLY 30-page variant BOM & Sales Order -> Invoice consumes 50-page variant BOM', async () => {
      const beforePaper = Number((await req('GET', `/api/inventory/${paperId}/workspace`, undefined, cookie)).json.workspace.stock.onHand); // 2000
      const beforeToner = Number((await req('GET', `/api/inventory/${tonerId}/workspace`, undefined, cookie)).json.workspace.stock.onHand); // 2000
      const beforeCover = Number((await req('GET', `/api/inventory/${coverId}/workspace`, undefined, cookie)).json.workspace.stock.onHand); // 200
      const beforeStaple = Number((await req('GET', `/api/inventory/${stapleId}/workspace`, undefined, cookie)).json.workspace.stock.onHand); // 500
      const beforeTape = Number((await req('GET', `/api/inventory/${tapeId}/workspace`, undefined, cookie)).json.workspace.stock.onHand); // 200

      // 1) Quote for 4 copies of 30 Pages Edition -> Convert to Invoice
      const qRes = await req(
        'POST',
        '/api/quotes',
        {
          customerId,
          title: 'Northmead 30-page Workbooks',
          taxRate: 0,
          lines: [
            {
              itemId: bookId,
              variantId: v30Id,
              variantName: '30 Pages Edition',
              description: 'School Revision Workbook - 30 Pages Edition',
              quantity: 4,
              rate: 2000,
            },
          ],
        },
        cookie
      );
      assert.equal(qRes.status, 201, qRes.text);
      const quoteId = Number(qRes.json.quote.id);
      assert.equal(Number(qRes.json.versions[0].lines[0].variantId), v30Id);
      assert.equal(Number(qRes.json.versions[0].lines[0].unitCost), 730);
      assert.equal(Number(qRes.json.quote.total_cost), 4 * 730);

      assert.equal((await req('POST', `/api/quotes/${quoteId}/approve`, {}, cookie)).status, 200);
      const convRes = await req('POST', `/api/quotes/${quoteId}/convert`, {}, cookie);
      assert.equal(convRes.status, 200, convRes.text);
      const invoiceId = Number(convRes.json.invoice.id);

      // 4 x 30 Pages BOM = 60 sheets, 120 toner imp, 4 covers, 8 staples, 4 binding tapes
      // FIFO cost uses oldest paper lot (@ K20): 60*20 + 120*5 + 4*100 + 8*5 + 4*20 = 1200 + 600 + 400 + 40 + 80 = 2320
      const invWs = await req('GET', `/api/invoices/${invoiceId}/workspace?includeCosts=true`, undefined, cookie);
      assert.equal(invWs.status, 200, invWs.text);
      assert.equal(Number(invWs.json.workspace.invoice.total), 8000);
      assert.equal(Number(invWs.json.workspace.invoice.totalCost), 2320);

      const midPaper = Number((await req('GET', `/api/inventory/${paperId}/workspace`, undefined, cookie)).json.workspace.stock.onHand);
      const midToner = Number((await req('GET', `/api/inventory/${tonerId}/workspace`, undefined, cookie)).json.workspace.stock.onHand);
      const midCover = Number((await req('GET', `/api/inventory/${coverId}/workspace`, undefined, cookie)).json.workspace.stock.onHand);
      const midStaple = Number((await req('GET', `/api/inventory/${stapleId}/workspace`, undefined, cookie)).json.workspace.stock.onHand);
      const midTape = Number((await req('GET', `/api/inventory/${tapeId}/workspace`, undefined, cookie)).json.workspace.stock.onHand);

      assert.equal(beforePaper - midPaper, 60, 'Paper consumed strictly equals 4 * 15 (no base BOM double-count)');
      assert.equal(beforeToner - midToner, 120);
      assert.equal(beforeCover - midCover, 4);
      assert.equal(beforeStaple - midStaple, 8);
      assert.equal(beforeTape - midTape, 4);

      // 2) Quote -> Sales Order -> Complete & Invoice for 2 copies of 50 Pages Edition
      const q2Res = await req(
        'POST',
        '/api/quotes',
        {
          customerId,
          title: 'Northmead 50-page Workbooks',
          taxRate: 0,
          lines: [
            {
              itemId: bookId,
              variantId: v50Id,
              variantName: '50 Pages Edition',
              description: 'School Revision Workbook - 50 Pages Edition',
              quantity: 2,
              rate: 3000,
            },
          ],
        },
        cookie
      );
      assert.equal(q2Res.status, 201, q2Res.text);
      const q2Id = Number(q2Res.json.quote.id);
      assert.equal(
        (await req('POST', `/api/quotes/${q2Id}/approve`, {}, cookie)).status,
        200
      );

      const soConv = await req('POST', `/api/estimates/${q2Id}/convert-to-sales-order`, {}, cookie);
      assert.equal(soConv.status, 201, soConv.text);
      const soId = Number(soConv.json.salesOrder.id);

      const completeRes = await req(
        'POST',
        `/api/sales-orders/${soId}/complete-and-invoice`,
        { invoiceDate: '2026-11-05' },
        cookie
      );
      assert.equal(completeRes.status, 201, completeRes.text);

      // 2 x 50 Pages BOM = 50 sheets, 100 toner imp, 2 covers, 6 staples, 2 binding tapes
      const afterPaper = Number((await req('GET', `/api/inventory/${paperId}/workspace`, undefined, cookie)).json.workspace.stock.onHand);
      const afterToner = Number((await req('GET', `/api/inventory/${tonerId}/workspace`, undefined, cookie)).json.workspace.stock.onHand);
      const afterCover = Number((await req('GET', `/api/inventory/${coverId}/workspace`, undefined, cookie)).json.workspace.stock.onHand);
      const afterStaple = Number((await req('GET', `/api/inventory/${stapleId}/workspace`, undefined, cookie)).json.workspace.stock.onHand);
      const afterTape = Number((await req('GET', `/api/inventory/${tapeId}/workspace`, undefined, cookie)).json.workspace.stock.onHand);

      assert.equal(midPaper - afterPaper, 50, 'Paper consumed strictly equals 2 * 25');
      assert.equal(midToner - afterToner, 100);
      assert.equal(midCover - afterCover, 2);
      assert.equal(midStaple - afterStaple, 6);
      assert.equal(midTape - afterTape, 2);

      return '30p Quote->Invoice consumed 60 sheets/120 imp/4 covers/8 staples/4 tapes; 50p SO->Invoice consumed 50 sheets/100 imp/2 covers/6 staples/2 tapes';
    });

    // -----------------------------------------------------------------------
    // CASE 4: Stationery Bulk Purchase -> Retail Sale Lifecycle
    // -----------------------------------------------------------------------
    await runCase('Suite 2: Stationery bought in Boxes of 12 (K120/Box => K10/Piece) & sold retail in Pieces', async () => {
      const penCreate = await req(
        'POST',
        '/api/inventory',
        {
          sku: 'STN-PEN-BLU',
          name: 'Fine Point Ballpoint Pen (Blue)',
          itemType: 'stationery',
          purchaseUnit: 'Box',
          usageUnit: 'Piece',
          conversionFactor: 12,
          purchaseUnitCost: 120,
          costBasis: 'purchase',
          salesPrice: 18,
          onHand: 0,
          reorderPoint: 12,
          isTaxable: false,
        },
        cookie
      );
      assert.equal(penCreate.status, 201, penCreate.text);
      const penId = Number(penCreate.json.item.id);
      assert.equal(Number(penCreate.json.item.purchase_unit_cost), 120);
      assert.equal(Number(penCreate.json.item.unit_cost), 10);
      assert.equal(penCreate.json.item.purchase_unit, 'Box');
      assert.equal(penCreate.json.item.usage_unit, 'Piece');
      assert.equal(Number(penCreate.json.item.conversion_factor), 12);

      // Receive 2 Boxes @ K120 via PO + Goods Receipt => 24 retail Pieces @ K10 (valuation K240)
      const poRes = await req(
        'POST',
        '/api/purchase-orders',
        {
          vendorId,
          poDate: '2026-11-03',
          lines: [{ itemId: penId, description: 'Ballpoint Pens (Box of 12)', quantity: 2, rate: 120 }],
        },
        cookie
      );
      assert.equal(poRes.status, 201, poRes.text);
      const grRes = await req(
        'POST',
        '/api/goods-receipts',
        { purchaseOrderId: poRes.json.purchaseOrder.id, receiptDate: '2026-11-03' },
        cookie
      );
      assert.equal(grRes.status, 201, grRes.text);

      let ws = (await req('GET', `/api/inventory/${penId}/workspace`, undefined, cookie)).json.workspace;
      assert.equal(Number(ws.stock.onHand), 24);
      assert.equal(Number(ws.stock.onHandPurchaseEquivalent), 2);
      assert.equal(Number(ws.stock.valuation), 240);
      assert.equal(Number(ws.item.avgCost), 10);
      assert.equal(Number(ws.item.purchaseUnitCost), 120);

      // Stock adjustment +1 Box (purchase unit) => +12 Pieces => 36 Pieces
      const adjPlusBox = await req(
        'POST',
        `/api/inventory/${penId}/adjust`,
        { adjustmentQty: 1, quantityUnit: 'purchase', unitCost: 120, reason: 'Found unopened box of 12' },
        cookie
      );
      assert.equal(adjPlusBox.status, 201, adjPlusBox.text);

      // Stock adjustment -2 Pieces (retail inventory unit) => 34 Pieces
      const adjMinusRetail = await req(
        'POST',
        `/api/inventory/${penId}/adjust`,
        { adjustmentQty: -2, quantityUnit: 'inventory', reason: 'Counter sample display' },
        cookie
      );
      assert.equal(adjMinusRetail.status, 201, adjMinusRetail.text);

      ws = (await req('GET', `/api/inventory/${penId}/workspace`, undefined, cookie)).json.workspace;
      assert.equal(Number(ws.stock.onHand), 34);
      assert.equal(Number(ws.stock.valuation), 340);

      // Retail Sale 1: POS Checkout of 5 Pieces @ K18 each => K90 revenue, K50 COGS, 29 Pieces left
      const posRes = await req(
        'POST',
        '/api/pos/checkout',
        {
          customerId,
          orderDate: '2026-11-05',
          isTaxExempt: true,
          tenderMode: 'cash',
          amountTendered: 100,
          lines: [
            {
              itemId: penId,
              description: 'Fine Point Ballpoint Pen (Blue)',
              quantity: 5,
              rate: 18,
              taxable: false,
            },
          ],
        },
        cookie
      );
      assert.equal(posRes.status, 201, posRes.text);
      assert.equal(Number(posRes.json.order.total), 90);

      // Retail Sale 2: Invoice of 4 Pieces @ K18 each => K72 revenue, K40 COGS, 25 Pieces left
      const invRes = await req(
        'POST',
        '/api/invoices',
        {
          customerId,
          invoiceDate: '2026-11-05',
          dueDate: '2026-12-05',
          taxRate: 0,
          lines: [{ itemId: penId, description: 'Fine Point Ballpoint Pen (Blue)', quantity: 4, rate: 18, taxable: false }],
        },
        cookie
      );
      assert.equal(invRes.status, 201, invRes.text);
      assert.equal(Number(invRes.json.invoice.total), 72);
      assert.equal(Number(invRes.json.invoice.totalCostNum), 40);
      assert.equal(Number(invRes.json.invoice.grossProfitNum), 32);

      ws = (await req('GET', `/api/inventory/${penId}/workspace`, undefined, cookie)).json.workspace;
      assert.equal(Number(ws.stock.onHand), 25);
      assert.equal(Number(ws.stock.valuation), 250);

      const biRes = await req('GET', '/api/bi/stock-valuation', undefined, cookie);
      assert.equal(biRes.status, 200, biRes.text);
      const biPen = biRes.json.items.find((i: any) => Number(i.itemId) === penId);
      assert.ok(biPen, 'Stationery item present in BI stock valuation');
      assert.equal(Number(biPen.onHand), 25);
      assert.equal(Number(biPen.unitCost), 10);
      assert.equal(Number(biPen.totalValue), 250);

      return 'Received 2 Boxes (24 pcs), +1 Box, -2 pcs => 34 pcs; sold 5 POS + 4 Inv => 25 pcs left, BI valuation=K250 (K10/pc)';
    });

    console.log(`\nALL ${results.length} VARIANT-BOM & STATIONERY-CONVERSION TESTS PASSED`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await db.close();
  }
}

main().catch(err => {
  console.error('Variant BOM & stationery units test failure:', err);
  process.exit(1);
});
