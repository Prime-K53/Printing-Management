import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import { getInventoryItemWorkspace } from '../../src/server/services/inventoryReadService.ts';

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-itemws-'));
  const baseCfg = loadServerConfig();
  const db = await createServerDatabase(
    { ...baseCfg, nodeEnv: 'test', isProduction: false, attachmentsDir: tmpDir },
    { inMemory: true, seedDemo: true }
  );
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  async function req(method: string, pathname: string, body?: any, cookie?: string) {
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
    const c = sc ? sc.split(';')[0] : cookie;
    return { status: res.status, json, cookie: c || cookie || '' };
  }

  try {
    // 1. Unauthenticated blocked
    const unauth = await req('GET', '/api/inventory/1/workspace');
    assert.equal(unauth.status, 401, 'unauthenticated workspace request must return 401');

    // Login as admin
    const login = await req('POST', '/api/auth/login', {
      identifier: 'admin',
      password: 'PrintingAdmin#2026',
    });
    assert.equal(login.status, 200);
    const cookie = login.cookie;

    // 2. Create all 4 canonical item types
    const rawRes = await req(
      'POST',
      '/api/inventory',
      {
        sku: 'WS-RM-80GSM',
        name: 'Bond Paper 80gsm Ream',
        itemType: 'raw_material',
        description: 'Internal offset bond paper',
        unitCost: 100,
        purchaseUnit: 'Ream',
        usageUnit: 'Sheet',
        conversionFactor: 500,
        reorderPoint: 10,
        location: 'Main Store',
        isTaxable: false,
      },
      cookie
    );
    assert.equal(rawRes.status, 201, `raw create failed: ${JSON.stringify(rawRes.json)}`);
    const rawId = Number(rawRes.json.item.id);

    // Adjust raw material stock +25 reams @ 100
    const adjRes = await req(
      'POST',
      `/api/inventory/${rawId}/adjust`,
      {
        adjustmentQty: 25,
        quantityUnit: 'purchase',
        unitCost: 100,
        reason: 'Opening test receipt',
      },
      cookie
    );
    assert.equal(adjRes.status, 201, `raw adjust failed: ${JSON.stringify(adjRes.json)}`);

    const prodRes = await req(
      'POST',
      '/api/inventory',
      {
        sku: 'WS-PP-BOOK',
        name: 'A4 Printed Exercise Book',
        itemType: 'printed_product',
        description: 'Made-to-order BOM product',
        salesPrice: 25,
        usageUnit: 'Book',
        isTaxable: true,
      },
      cookie
    );
    assert.equal(prodRes.status, 201, `prod create failed: ${JSON.stringify(prodRes.json)}`);
    const prodId = Number(prodRes.json.item.id);

    // Attach BOM: 10 sheets of raw material per book (10 * 0.20 = 2.00 BOM cost)
    const bomRes = await req(
      'PUT',
      `/api/inventory/${prodId}/bom`,
      {
        bomLines: [{ rawMaterialItemId: rawId, quantityPerUnit: 10, notes: 'Inner sheets' }],
      },
      cookie
    );
    assert.equal(bomRes.status, 200, `bom update failed: ${JSON.stringify(bomRes.json)}`);

    const statRes = await req(
      'POST',
      '/api/inventory',
      {
        sku: 'WS-ST-PEN',
        name: 'Blue Ballpoint Pen Box',
        itemType: 'stationery',
        description: 'Stocked stationery finished good',
        unitCost: 30,
        salesPrice: 50,
        purchaseUnit: 'Box',
        usageUnit: 'Box',
        reorderPoint: 5,
        location: 'Retail Shelf',
        isTaxable: true,
      },
      cookie
    );
    assert.equal(statRes.status, 201, `stationery create failed: ${JSON.stringify(statRes.json)}`);
    const statId = Number(statRes.json.item.id);

    const statAdj = await req(
      'POST',
      `/api/inventory/${statId}/adjust`,
      { adjustmentQty: 20, unitCost: 30, reason: 'Initial stock' },
      cookie
    );
    assert.equal(statAdj.status, 201, `stationery adjust failed: ${JSON.stringify(statAdj.json)}`);

    // Sell 4 boxes of stationery on an invoice
    const custs = await req('GET', '/api/customers', undefined, cookie);
    const custId = Number(custs.json.customers?.[0]?.id);
    assert.ok(custId > 0);
    const invRes = await req(
      'POST',
      '/api/invoices',
      {
        customerId: custId,
        taxRate: 0,
        lines: [{ itemId: statId, description: 'Blue Ballpoint Pen Box', quantity: 4, rate: 50, taxable: false }],
      },
      cookie
    );
    assert.equal(invRes.status, 201, `invoice create failed: ${JSON.stringify(invRes.json)}`);

    const svcRes = await req(
      'POST',
      '/api/inventory',
      {
        sku: 'WS-SV-BIND',
        name: 'Spiral Binding Service',
        itemType: 'printing_service',
        description: 'Non-stock finishing service',
        unitCost: 4,
        salesPrice: 15,
        usageUnit: 'Book',
        isTaxable: true,
      },
      cookie
    );
    assert.equal(svcRes.status, 201, `service create failed: ${JSON.stringify(svcRes.json)}`);
    const svcId = Number(svcRes.json.item.id);

    // 3. Assert RAW MATERIAL workspace
    const rawWsRes = await req('GET', `/api/inventory/${rawId}/workspace`, undefined, cookie);
    assert.equal(rawWsRes.status, 200, `raw workspace failed: ${JSON.stringify(rawWsRes.json)}`);
    const rawWs = rawWsRes.json.workspace;
    assert.equal(rawWs.capabilities.itemType, 'raw_material');
    assert.equal(rawWs.capabilities.tracksInventory, true);
    assert.equal(rawWs.capabilities.directSaleEligible, false);
    assert.equal(rawWs.capabilities.procurementEligible, true);
    assert.equal(rawWs.capabilities.bomMode, 'where_used');
    assert.equal(rawWs.item.salesPrice, null, 'raw material must not expose a selling price');
    assert.equal(rawWs.item.usageUnitCost, '0.2000', '100 / 500 sheets = 0.2000');
    assert.equal(rawWs.stock.onHand, '12500.0000', '25 reams * 500 sheets = 12500 sheets');
    assert.equal(rawWs.stock.onHandPurchaseEquivalent, '25.000000');
    assert.equal(rawWs.stock.valuation, '2500.0000');
    assert.ok(rawWs.stock.ledger.length >= 1, 'raw material ledger must include adjustment');
    assert.equal(rawWs.bomWhereUsed.length, 1, 'raw material where-used must include printed product');
    assert.equal(rawWs.bomWhereUsed[0].parentItemId, prodId);
    assert.equal(rawWs.profitability, null, 'raw material must not have direct-sale profitability');

    // 4. Assert PRINTED PRODUCT workspace (non-stock, BOM-based)
    const prodWsRes = await req('GET', `/api/inventory/${prodId}/workspace`, undefined, cookie);
    assert.equal(prodWsRes.status, 200, `prod workspace failed: ${JSON.stringify(prodWsRes.json)}`);
    const prodWs = prodWsRes.json.workspace;
    assert.equal(prodWs.capabilities.itemType, 'printed_product');
    assert.equal(prodWs.capabilities.tracksInventory, false);
    assert.equal(prodWs.capabilities.bomMode, 'required');
    assert.equal(prodWs.stock, null, 'printed product must never fabricate stock');
    assert.equal(prodWs.item.onHand, null);
    assert.equal(prodWs.bom.components.length, 1);
    assert.equal(prodWs.item.bomUnitCost, '2.0000', '10 sheets * 0.20 = 2.0000');
    assert.equal(prodWs.profitability.expectedUnitProfit, '23.0000', '25 - 2 = 23.0000');

    // 5. Assert STATIONERY workspace (stocked finished good + sales history)
    const statWsRes = await req('GET', `/api/inventory/${statId}/workspace`, undefined, cookie);
    assert.equal(statWsRes.status, 200, `stat workspace failed: ${JSON.stringify(statWsRes.json)}`);
    const statWs = statWsRes.json.workspace;
    assert.equal(statWs.capabilities.itemType, 'stationery');
    assert.equal(statWs.capabilities.tracksInventory, true);
    assert.equal(statWs.capabilities.directSaleEligible, true);
    assert.equal(statWs.capabilities.procurementEligible, true);
    assert.equal(statWs.capabilities.bomEligible, false);
    assert.equal(statWs.stock.onHand, '16.0000', '20 - 4 sold = 16.0000');
    assert.equal(statWs.salesHistory.length, 1);
    assert.equal(statWs.profitability.realizedUnits, '4.0000');
    assert.equal(statWs.profitability.realizedRevenue, '200.0000');

    // 6. Assert SERVICE workspace (non-stock, optional BOM)
    const svcWsRes = await req('GET', `/api/inventory/${svcId}/workspace`, undefined, cookie);
    assert.equal(svcWsRes.status, 200, `svc workspace failed: ${JSON.stringify(svcWsRes.json)}`);
    const svcWs = svcWsRes.json.workspace;
    assert.equal(svcWs.capabilities.itemType, 'printing_service');
    assert.equal(svcWs.capabilities.tracksInventory, false);
    assert.equal(svcWs.capabilities.bomMode, 'optional');
    assert.equal(svcWs.stock, null, 'service must never fabricate stock');
    assert.equal(svcWs.item.onHand, null);
    assert.equal(svcWs.item.salesPrice, '15.0000');
    assert.equal(svcWs.profitability.expectedUnitProfit, '11.0000');

    // 7. Server-side cost redaction check
    const activeCompanyId = Number(login.json.companies?.[0]?.id || 1);
    const redacted = await db.withCompanyDb(activeCompanyId, async tx =>
      getInventoryItemWorkspace(tx, activeCompanyId, prodId, { includeCosts: false })
    );
    assert.equal(redacted.item.unitCost, null);
    assert.equal(redacted.item.avgCost, null);
    assert.equal(redacted.item.bomUnitCost, null);
    assert.equal(redacted.bom?.computedUnitCost, null);
    assert.equal(redacted.bom?.components[0].extended_unit_cost, null);
    assert.equal(redacted.profitability?.expectedUnitProfit, null);
    assert.equal(redacted.profitability?.expectedMarginPct, null);
    assert.equal(redacted.permissions.canReadCosts, false);

    // 8. Missing item returns 404
    const missing = await req('GET', '/api/inventory/999999/workspace', undefined, cookie);
    assert.equal(missing.status, 404);

    // 9. Cross-tenant isolation: another company context cannot read company A's item
    const isolatedCompanyId = activeCompanyId + 9999;
    await assert.rejects(
      () =>
        db.withCompanyDb(isolatedCompanyId, async tx =>
          getInventoryItemWorkspace(tx, isolatedCompanyId, rawId, { includeCosts: true })
        ),
      (err: any) => err?.status === 404 || err?.code === 'ITEM_NOT_FOUND'
    );

    console.log('ALL UNIFIED ITEM DETAILS WORKSPACE TESTS PASSED');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
