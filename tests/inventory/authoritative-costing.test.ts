/**
 * Authoritative Raw Material Conversion, Moving Weighted-Average Valuation,
 * BOM Roll-up Costing & Downstream Profitability Integration Tests (Tests A–I).
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import {
  calcGrossMarginMetrics,
  calcInventoryUnitCostFromPurchase6,
  calcWeightedAvgInventoryUnitCost6,
  convertPurchaseToInventoryQty6,
  formatDecimal6,
  parseDecimal6,
} from '../../src/shared/costingMath.ts';

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-auth-costing-'));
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

    // Seed vendor & customer for PO / Quote / Invoice / Production lifecycle
    const vendorRes = await req(
      'POST',
      '/api/vendors',
      { name: 'Lusaka Paper Supply', companyName: 'Lusaka Paper Supply Ltd', terms: 'Net 30' },
      cookie
    );
    assert.equal(vendorRes.status, 201, vendorRes.text);
    const vendorId = Number(vendorRes.json.vendor.id);

    const authCompanyId = Number(login.json?.activeCompanyId || 1);
    const { districtId: authDistrictId, zoneId: authZoneId } = await db.withCompanyDb(authCompanyId, async tx => {
      const d = await tx.query<{ id: number }>(
        `INSERT INTO school_districts (company_id, code, name, region)
         VALUES ($1, 'LLW-AC', 'Lilongwe AC', 'Central') RETURNING id`,
        [authCompanyId]
      );
      const did = Number(d.rows[0].id);
      const z = await tx.query<{ id: number }>(
        `INSERT INTO school_zones (company_id, district_id, code, name)
         VALUES ($1, $2, 'LLW-AC-Z1', 'Lilongwe AC Zone') RETURNING id`,
        [authCompanyId, did]
      );
      return { districtId: did, zoneId: Number(z.rows[0].id) };
    });

    const custRes = await req(
      'POST',
      '/api/customers',
      {
        name: 'Bursar',
        companyName: 'Central Basic School',
        customerType: 'school',
        terms: 'Net 30',
        districtId: authDistrictId,
        zoneId: authZoneId,
      },
      cookie
    );
    assert.equal(custRes.status, 201, custRes.text);
    const customerId = Number(custRes.json.customer.id);

    const machineRes = await req(
      'POST',
      '/api/printing/machines',
      { machineCode: 'KYOCERA-P1', name: 'Kyocera EcoSys Press', machineType: 'digital_press', supportsDuplex: true, maxPaperSize: 'A3', clickCostPerImp: 0 },
      cookie
    );
    assert.equal(machineRes.status, 201, machineRes.text);
    const machineId = Number(machineRes.json.machine.id);

    let paperId = 0;
    let tonerId = 0;
    let bookId = 0;

    // -------------------------------------------------------------------------
    // TEST A: Paper purchase-unit conversion & receipt
    // -------------------------------------------------------------------------
    await runCase('Test A: Paper conversion & receipt (K16,500 / 500 = K33.00/Sheet)', async () => {
      const createRes = await req(
        'POST',
        '/api/inventory',
        {
          sku: 'RM-A4-80G-AUTH',
          name: 'A4 80gsm White Bond Paper',
          itemType: 'raw_material',
          purchaseUnit: 'Ream',
          usageUnit: 'Sheet',
          conversionFactor: 500,
          purchaseUnitCost: 16500,
          costBasis: 'purchase',
          onHand: 0,
          reorderPoint: 1000,
        },
        cookie
      );
      assert.equal(createRes.status, 201, createRes.text);
      paperId = Number(createRes.json.item.id);
      assert.equal(Number(createRes.json.item.purchase_unit_cost), 16500);
      assert.equal(Number(createRes.json.item.unit_cost), 33);

      // Receive 1 Ream @ K16,500 via PO -> Goods Receipt
      const poRes = await req(
        'POST',
        '/api/purchase-orders',
        {
          vendorId,
          poDate: '2026-11-01',
          lines: [{ itemId: paperId, description: 'A4 80gsm Bond Ream', quantity: 1, rate: 16500 }],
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

      const wsRes = await req('GET', `/api/inventory/${paperId}/workspace`, undefined, cookie);
      assert.equal(wsRes.status, 200, wsRes.text);
      const ws = wsRes.json.workspace;
      assert.equal(Number(ws.stock.onHand), 500);
      assert.equal(Number(ws.stock.onHandPurchaseEquivalent), 1);
      assert.equal(Number(ws.stock.valuation), 16500);
      assert.equal(Number(ws.item.avgCost), 33);
      assert.equal(Number(ws.item.usageUnitCost), 33);
      assert.equal(Number(ws.item.purchaseUnitCost), 16500);

      return 'onHand=500 Sheets (1 Ream), valuation=K16,500, avgCost=K33.00/Sheet';
    });

    // -------------------------------------------------------------------------
    // TEST B: Toner purchase-unit conversion & receipt
    // -------------------------------------------------------------------------
    await runCase('Test B: Toner conversion & receipt (K70,000 / 20,000 = K3.50/Impression)', async () => {
      const createRes = await req(
        'POST',
        '/api/inventory',
        {
          sku: 'RM-TONER-K-AUTH',
          name: 'Kyocera TK-1124 Toner Cartridge',
          itemType: 'raw_material',
          purchaseUnit: 'Cartridge',
          usageUnit: 'Impression',
          conversionFactor: 20000,
          purchaseUnitCost: 70000,
          costBasis: 'purchase',
          onHand: 0,
          reorderPoint: 5000,
        },
        cookie
      );
      assert.equal(createRes.status, 201, createRes.text);
      tonerId = Number(createRes.json.item.id);
      assert.equal(Number(createRes.json.item.purchase_unit_cost), 70000);
      assert.equal(Number(createRes.json.item.unit_cost), 3.5);

      const poRes = await req(
        'POST',
        '/api/purchase-orders',
        {
          vendorId,
          poDate: '2026-11-01',
          lines: [{ itemId: tonerId, description: 'Kyocera TK-1124 Cartridge', quantity: 1, rate: 70000 }],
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

      const wsRes = await req('GET', `/api/inventory/${tonerId}/workspace`, undefined, cookie);
      assert.equal(wsRes.status, 200, wsRes.text);
      const ws = wsRes.json.workspace;
      assert.equal(Number(ws.stock.onHand), 20000);
      assert.equal(Number(ws.stock.onHandPurchaseEquivalent), 1);
      assert.equal(Number(ws.stock.valuation), 70000);
      assert.equal(Number(ws.item.avgCost), 3.5);
      assert.equal(Number(ws.item.usageUnitCost), 3.5);
      assert.equal(Number(ws.item.purchaseUnitCost), 70000);

      return 'onHand=20,000 Impressions (1 Cartridge), valuation=K70,000, avgCost=K3.50/Impression';
    });

    // -------------------------------------------------------------------------
    // TEST C & D: Custom School Exercise Book (`fdff`) BOM roll-up consistency & selling price
    // -------------------------------------------------------------------------
    await runCase('Tests C & D: Product fdff BOM roll-up (K2,800) & manual selling price (K6,500) across all screens', async () => {
      // Simulate product created with stale legacy standard cost (K6.40) and manual selling price K6,500
      const prodRes = await req(
        'POST',
        '/api/inventory',
        {
          sku: 'fdff',
          name: 'Custom School Exercise Book',
          itemType: 'printed_product',
          unitCost: 6.4,
          salesPrice: 6500,
          usageUnit: 'Book',
          isTaxable: false,
        },
        cookie
      );
      assert.equal(prodRes.status, 201, prodRes.text);
      bookId = Number(prodRes.json.item.id);

      const bomRes = await req(
        'PUT',
        `/api/inventory/${bookId}/bom`,
        {
          bomLines: [
            { rawMaterialItemId: paperId, quantityPerUnit: 70, notes: 'Inner bond sheets' },
            { rawMaterialItemId: tonerId, quantityPerUnit: 140, notes: 'Duplex cover + ruled pages' },
          ],
        },
        cookie
      );
      assert.equal(bomRes.status, 200, bomRes.text);
      assert.equal(Number(bomRes.json.bomUnitCost), 2800);

      // 1. Inventory listing
      const listRes = await req('GET', '/api/inventory', undefined, cookie);
      assert.equal(listRes.status, 200);
      const listRow = listRes.json.items.find((i: any) => Number(i.id) === bookId);
      assert.equal(Number(listRow.bom_unit_cost), 2800);
      assert.equal(Number(listRow.effective_unit_cost), 2800);
      assert.equal(Number(listRow.unit_cost), 2800);
      assert.equal(Number(listRow.sales_price), 6500);

      // 2. Inventory item detail
      const detailRes = await req('GET', `/api/inventory/${bookId}`, undefined, cookie);
      assert.equal(detailRes.status, 200);
      assert.equal(Number(detailRes.json.item.bom_unit_cost), 2800);
      assert.equal(Number(detailRes.json.item.effective_unit_cost), 2800);
      assert.equal(Number(detailRes.json.item.sales_price), 6500);
      assert.equal(detailRes.json.bom.length, 2);

      // 3. Item Details Workspace
      const wsRes = await req('GET', `/api/inventory/${bookId}/workspace`, undefined, cookie);
      assert.equal(wsRes.status, 200);
      const ws = wsRes.json.workspace;
      assert.equal(Number(ws.item.bomUnitCost), 2800);
      assert.equal(Number(ws.item.effectiveUnitCost), 2800);
      assert.equal(Number(ws.item.salesPrice), 6500);
      assert.equal(Number(ws.bom.computedUnitCost), 2800);
      assert.equal(Number(ws.profitability.expectedUnitProfit), 3700);
      assert.equal(ws.profitability.expectedMarginPct, '56.92%');

      // 4. BOM endpoint
      const getBomRes = await req('GET', `/api/inventory/${bookId}/bom`, undefined, cookie);
      assert.equal(getBomRes.status, 200);
      assert.equal(Number(getBomRes.json.computedUnitCost), 2800);
      assert.equal(Number(getBomRes.json.components[0].extended_unit_cost), 2310);
      assert.equal(Number(getBomRes.json.components[1].extended_unit_cost), 490);

      // 5. BI stock valuation
      const biRes = await req('GET', '/api/bi/stock-valuation', undefined, cookie);
      assert.equal(biRes.status, 200);
      const biBook = biRes.json.items.find((i: any) => Number(i.itemId) === bookId);
      assert.equal(Number(biBook.unitCost), 2800);
      assert.equal(Number(biBook.totalValue), 0);

      return 'All 5 read endpoints agree: unitCost=K2,800, price=K6,500, profit=K3,700, margin=56.92%';
    });

    // -------------------------------------------------------------------------
    // TEST F & I (before price change): Full Commercial & Production Cycle + Snapshot Preservation
    // -------------------------------------------------------------------------
    let firstInvoiceId = 0;
    await runCase('Test F: Full commercial cycle (Quote -> Invoice -> Production) for qty 10 of fdff', async () => {
      // Quotation for 10 Books @ K6,500 (omitting unitCost so server resolves authoritative BOM K2,800)
      const quoteRes = await req(
        'POST',
        '/api/quotes',
        {
          customerId,
          title: 'Custom School Exercise Books (10 pcs)',
          taxRate: 0,
          lines: [{ itemId: bookId, description: 'Custom School Exercise Book', quantity: 10, rate: 6500 }],
        },
        cookie
      );
      assert.equal(quoteRes.status, 201, quoteRes.text);
      const quoteId = Number(quoteRes.json.quote.id);
      assert.equal(Number(quoteRes.json.quote.total), 65000);
      assert.equal(Number(quoteRes.json.quote.total_cost), 28000);
      assert.equal(Number(quoteRes.json.versions[0].lines[0].unitCost), 2800);

      // Approve quote
      assert.equal((await req('POST', `/api/quotes/${quoteId}/status`, { status: 'sent' }, cookie)).status, 200);
      assert.equal((await req('POST', `/api/quotes/${quoteId}/status`, { status: 'accepted' }, cookie)).status, 200);

      // Receive 1 additional Ream @ K16,500 so 1,000 Sheets are available for the 10-book order (700 Sheets)
      const extraPo = await req(
        'POST',
        '/api/purchase-orders',
        {
          vendorId,
          poDate: '2026-11-04',
          lines: [{ itemId: paperId, description: 'A4 80gsm Bond Ream #2', quantity: 1, rate: 16500 }],
        },
        cookie
      );
      assert.equal(extraPo.status, 201, extraPo.text);
      assert.equal(
        (await req('POST', '/api/goods-receipts', { purchaseOrderId: extraPo.json.purchaseOrder.id, receiptDate: '2026-11-04' }, cookie)).status,
        201
      );

      // Create Invoice for qty 10 of fdff @ K6,500
      const invRes = await req(
        'POST',
        '/api/invoices',
        {
          customerId,
          invoiceDate: '2026-11-05',
          dueDate: '2026-12-05',
          taxRate: 0,
          lines: [{ itemId: bookId, description: 'Custom School Exercise Book', quantity: 10, rate: 6500, taxable: false }],
        },
        cookie
      );
      assert.equal(invRes.status, 201, invRes.text);
      firstInvoiceId = Number(invRes.json.invoice.id);
      assert.equal(Number(invRes.json.invoice.total), 65000);
      assert.equal(Number(invRes.json.invoice.totalCostNum), 28000);
      assert.equal(Number(invRes.json.invoice.grossProfitNum), 37000);

      // Verify raw stock relieved by exact BOM consumption: 1,000 - 700 = 300 Sheets; 20,000 - 1,400 = 18,600 Impressions
      const pWs = await req('GET', `/api/inventory/${paperId}/workspace`, undefined, cookie);
      const tWs = await req('GET', `/api/inventory/${tonerId}/workspace`, undefined, cookie);
      assert.equal(Number(pWs.json.workspace.stock.onHand), 300, '1000 - 700 = 300 Sheets');
      assert.equal(Number(tWs.json.workspace.stock.onHand), 18600, '20000 - 1400 = 18600 Impressions');

      // Production job with same BOM materials for 10 books (700 sheets / 1400 imp = 70/book sheets & 140/book imp)
      const jobRes = await req(
        'POST',
        '/api/printing/jobs',
        {
          jobType: 'printed_product',
          machineId,
          customerId,
          inventoryItemId: bookId,
          rawPaperItemId: paperId,
          rawTonerItemId: tonerId,
          title: 'Custom School Exercise Book (10 pcs)',
          pages: 140,
          copies: 10,
          orderedQty: 10,
          printSide: 'Duplex',
          manualSellingPrice: 65000,
          jobDate: '2026-11-05',
        },
        cookie
      );
      assert.equal(jobRes.status, 201, jobRes.text);
      assert.equal(Number(jobRes.json.job.sheetsUsed), 700);
      assert.equal(Number(jobRes.json.job.impressionsUsed), 1400);
      assert.equal(Number(jobRes.json.job.paperCost), 23100);
      assert.equal(Number(jobRes.json.job.tonerCost), 4900);
      assert.equal(Number(jobRes.json.job.totalCost), 28000);
      assert.equal(Number(jobRes.json.job.profit), 37000);

      // Verify BI profitability report matches
      const kpiRes = await req('GET', '/api/bi/kpi-scorecard', undefined, cookie);
      assert.equal(kpiRes.status, 200);
      assert.ok(Number(kpiRes.json.kpis.totalRevenue) >= 65000);

      return 'Quote=K28,000 cost, Invoice=K28,000 COGS / K37,000 profit (56.92%), Production Job=K28,000 material / K37,000 profit';
    });

    // -------------------------------------------------------------------------
    // TEST E & I: Weighted-average update on subsequent purchase + historical invoice preservation
    // -------------------------------------------------------------------------
    await runCase('Tests E & I: Weighted-average receipt updates BOM (K2,940 / 54.77%) while preserving posted invoice snapshot & selling price', async () => {
      // Clear remaining 300 Sheets to 0 so Test E begins from clean 0 baseline
      const clearAdj = await req(
        'POST',
        `/api/inventory/${paperId}/adjust`,
        { adjustmentQty: -300, quantityUnit: 'inventory', unitCost: 33, reason: 'Reset baseline for Test E' },
        cookie
      );
      assert.equal(clearAdj.status, 201, clearAdj.text);

      // Receive 1st Ream (500 Sheets) @ K16,500
      const po1 = await req(
        'POST',
        '/api/purchase-orders',
        {
          vendorId,
          poDate: '2026-11-06',
          lines: [{ itemId: paperId, description: 'Batch 1 @ 16500', quantity: 1, rate: 16500 }],
        },
        cookie
      );
      assert.equal(po1.status, 201);
      assert.equal((await req('POST', '/api/goods-receipts', { purchaseOrderId: po1.json.purchaseOrder.id, receiptDate: '2026-11-06' }, cookie)).status, 201);

      // Receive 2nd Ream (500 Sheets) @ K18,500
      // Total stock = 1,000 Sheets, Total Value = K35,000 -> Avg Cost = K35.00/Sheet (K17,500/Ream)
      const po2 = await req(
        'POST',
        '/api/purchase-orders',
        {
          vendorId,
          poDate: '2026-11-07',
          lines: [{ itemId: paperId, description: 'Batch 2 @ 18500', quantity: 1, rate: 18500 }],
        },
        cookie
      );
      assert.equal(po2.status, 201);
      assert.equal((await req('POST', '/api/goods-receipts', { purchaseOrderId: po2.json.purchaseOrder.id, receiptDate: '2026-11-07' }, cookie)).status, 201);

      const pWs = await req('GET', `/api/inventory/${paperId}/workspace`, undefined, cookie);
      assert.equal(Number(pWs.json.workspace.stock.onHand), 1000);
      assert.equal(Number(pWs.json.workspace.stock.valuation), 35000);
      assert.equal(Number(pWs.json.workspace.item.avgCost), 35);
      assert.equal(Number(pWs.json.workspace.item.avgPurchaseUnitCost), 17500);

      // fdff BOM roll-up must now be 70 * 35 + 140 * 3.50 = 2450 + 490 = 2940.00
      // Selling price MUST still be 6500.00; Gross margin = (6500 - 2940) / 6500 = 54.77%
      const bWs = await req('GET', `/api/inventory/${bookId}/workspace`, undefined, cookie);
      assert.equal(Number(bWs.json.workspace.item.bomUnitCost), 2940);
      assert.equal(Number(bWs.json.workspace.item.salesPrice), 6500);
      assert.equal(Number(bWs.json.workspace.profitability.expectedUnitProfit), 3560);
      assert.equal(bWs.json.workspace.profitability.expectedMarginPct, '54.77%');

      // Test I: Verify previously posted invoice still retains K2,800/unit cost (K28,000 total COGS)
      const invDetail = await req('GET', `/api/invoices/${firstInvoiceId}/workspace?includeCosts=true`, undefined, cookie);
      assert.equal(invDetail.status, 200, invDetail.text);
      assert.equal(Number(invDetail.json.workspace.invoice.totalCost), 28000);
      assert.equal(Number(invDetail.json.workspace.invoice.grossProfit), 37000);
      assert.equal(Number(invDetail.json.workspace.lines[0].unitCost), 2800);
      assert.equal(Number(invDetail.json.workspace.lines[0].totalCost), 28000);

      return 'Weighted avg=K35.00/Sheet, BOM=K2,940.00 (54.77% GM), selling price preserved at K6,500, historical invoice COGS preserved at K28,000';
    });

    // -------------------------------------------------------------------------
    // TEST G: Conversion factor 0 and negative values rejected cleanly
    // -------------------------------------------------------------------------
    await runCase('Test G: Zero & negative conversion factors rejected with HTTP 400', async () => {
      const zeroRes = await req(
        'POST',
        '/api/inventory',
        {
          sku: 'RM-ZERO-CF',
          name: 'Invalid Zero Conversion Material',
          itemType: 'raw_material',
          purchaseUnit: 'Box',
          usageUnit: 'Piece',
          conversionFactor: 0,
          purchaseUnitCost: 1000,
        },
        cookie
      );
      assert.equal(zeroRes.status, 400);
      assert.equal(zeroRes.json.code, 'INVALID_CONVERSION_FACTOR');

      const negRes = await req(
        'PATCH',
        `/api/inventory/${paperId}`,
        { conversionFactor: -5 },
        cookie
      );
      assert.equal(negRes.status, 400);
      assert.equal(negRes.json.code, 'INVALID_CONVERSION_FACTOR');

      // Also verify EditItemModal PATCH payload succeeds on seeded raw material id=1 and toner material
      const editSeedPaper = await req(
        'PATCH',
        '/api/inventory/1',
        {
          sku: 'RM-A4-80G',
          name: 'A4 80gsm White Bond Paper',
          description: null,
          reorderPoint: 12500,
          purchaseUnitCost: 16500,
          costBasis: 'purchase',
          salesPrice: 0,
          purchaseUnit: 'Ream',
          usageUnit: 'Sheet',
          conversionFactor: 500,
        },
        cookie
      );
      assert.equal(editSeedPaper.status, 200, editSeedPaper.text);
      assert.equal(Number(editSeedPaper.json.item.unit_cost), 33);

      const editToner = await req(
        'PATCH',
        `/api/inventory/${tonerId}`,
        {
          sku: 'RM-TONER-K-AUTH',
          name: 'Kyocera TK-1124 Toner Cartridge',
          description: null,
          reorderPoint: 0,
          purchaseUnitCost: 70000,
          costBasis: 'purchase',
          salesPrice: 0,
          purchaseUnit: 'Cartridge',
          usageUnit: 'Impression',
          conversionFactor: 20000,
        },
        cookie
      );
      assert.equal(editToner.status, 200, editToner.text);
      assert.equal(Number(editToner.json.item.unit_cost), 3.5);

      return 'conversionFactor=0 and -5 rejected cleanly; PATCH /api/inventory/1 & toner EditItemModal payloads succeed';
    });

    // -------------------------------------------------------------------------
    // TEST H: Generic configurable raw materials (no hardcoded SKUs)
    // -------------------------------------------------------------------------
    await runCase('Test H: Arbitrary configurable purchase-to-usage conversions (Roll->m, Bottle->ml, Box->Staples)', async () => {
      const configs = [
        { sku: 'RM-VINYL-ROLL', name: 'Vinyl Roll 50m', purchaseUnit: 'Roll', usageUnit: 'm', conversionFactor: 50, purchaseUnitCost: 2500, expectedUsageCost: 50 },
        { sku: 'RM-INK-CMYK', name: 'Cyan Dye Ink 1000ml', purchaseUnit: 'Bottle', usageUnit: 'ml', conversionFactor: 1000, purchaseUnitCost: 45000, expectedUsageCost: 45 },
        { sku: 'RM-STAPLES', name: 'Heavy Duty Staples Box', purchaseUnit: 'Box', usageUnit: 'Staple', conversionFactor: 1000, purchaseUnitCost: 12500, expectedUsageCost: 12.5 },
      ];
      for (const c of configs) {
        const res = await req(
          'POST',
          '/api/inventory',
          {
            sku: c.sku,
            name: c.name,
            itemType: 'raw_material',
            purchaseUnit: c.purchaseUnit,
            usageUnit: c.usageUnit,
            conversionFactor: c.conversionFactor,
            purchaseUnitCost: c.purchaseUnitCost,
            costBasis: 'purchase',
            onHand: 2,
            quantityUnit: 'purchase',
          },
          cookie
        );
        assert.equal(res.status, 201, res.text);
        const item = res.json.item;
        assert.equal(Number(item.unit_cost), c.expectedUsageCost);
        assert.equal(Number(item.on_hand), 2 * c.conversionFactor);
      }

      // Direct unit-math check on shared costingMath.ts primitives
      const qty6 = convertPurchaseToInventoryQty6(parseDecimal6(1), parseDecimal6(500));
      assert.equal(formatDecimal6(qty6), '500.000000');
      const uc6 = calcInventoryUnitCostFromPurchase6(parseDecimal6(16500), parseDecimal6(500));
      assert.equal(formatDecimal6(uc6), '33.000000');
      const wavg6 = calcWeightedAvgInventoryUnitCost6({
        currentQty6: parseDecimal6(500),
        currentAvgCost6: parseDecimal6(33),
        receivedQty6: parseDecimal6(500),
        receivedTotalCost6: parseDecimal6(18500),
      });
      assert.equal(formatDecimal6(wavg6), '35.000000');
      const gm = calcGrossMarginMetrics({ sellingPrice: 6500, unitCost: 2800 });
      assert.equal(gm.grossMarginDisplay, '56.92%');

      return 'All arbitrary conversion factors + costingMath primitives verified';
    });

    console.log(`\nALL ${results.length} AUTHORITATIVE COSTING INTEGRATION TESTS PASSED`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await db.close();
  }
}

main().catch(err => {
  console.error('Authoritative costing test failure:', err);
  process.exit(1);
});
