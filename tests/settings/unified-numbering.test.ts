import assert from 'node:assert/strict';
import { startTestServer, loginAdmin } from '../helpers/testServer.ts';

async function main() {
  console.log('=== Unified Numbering Design & Statement Record Link Suite ===\n');
  const srv = await startTestServer();

  try {
    const { client: admin } = await loginAdmin(srv.baseUrl);

    // 1. Configure a single unified design (P24-015) across all numbering platforms
    const upd = await admin.request('PUT', '/api/settings/sections/documentNumbering', {
      body: { unifiedDesign: 'p24-015', zeroPadding: 4 },
    });
    assert.equal(upd.status, 200, 'PUT documentNumbering should return 200');
    assert.equal(
      upd.json.settings.documentNumbering.unifiedDesign,
      'P24-015',
      'Unified design should normalize to uppercase P24-015'
    );
    console.log('  [PASS] Saved unifiedDesign P24-015 in documentNumbering settings');

    // 2. Verify /api/next-number across all scopes reflects {IDENTITY}-P24-015-{SEQ}
    const expectedByScope: Array<[string, RegExp]> = [
      ['scope=invoice', /^INV-P24-015-\d{4,}$/],
      ['scope=sales_receipt', /^SR-P24-015-\d{4,}$/],
      ['scope=receipt', /^RCP-P24-015-\d{4,}$/],
      ['scope=estimate', /^EST-P24-015-\d{4,}$/],
      ['scope=quote', /^EST-P24-015-\d{4,}$/],
      ['scope=credit_memo', /^CM-P24-015-\d{4,}$/],
      ['scope=delivery_note', /^DN-P24-015-\d{4,}$/],
      ['scope=purchase_order', /^PO-P24-015-\d{4,}$/],
      ['scope=bill', /^BILL-P24-015-\d{4,}$/],
      ['scope=vendor_credit', /^VC-P24-015-\d{4,}$/],
      ['scope=job', /^JOB-P24-015-\d{4,}$/],
      ['scope=pos', /^POS-P24-015-\d{4,}$/],
      ['scope=expense', /^EXP-P24-015-\d{4,}$/],
      ['scope=journal', /^JE-P24-015-\d{4,}$/],
      ['scope=sku&itemType=raw_material', /^RAW-P24-015-\d{4,}$/],
      ['scope=sku&itemType=printed_product', /^PRT-P24-015-\d{4,}$/],
      ['scope=sku&itemType=stationery', /^STN-P24-015-\d{4,}$/],
      ['scope=sku&itemType=printing_service', /^SRV-P24-015-\d{4,}$/],
    ];

    for (const [qs, regex] of expectedByScope) {
      const r = await admin.request('GET', `/api/next-number?${qs}`);
      assert.equal(r.status, 200, `GET /api/next-number?${qs} expected 200, got ${r.status}`);
      assert.match(
        String(r.json.number),
        regex,
        `Scope ${qs} returned "${r.json.number}", expected match ${regex}`
      );
    }
    console.log('  [PASS] All 18 document & SKU next-number scopes follow {IDENTITY}-P24-015-{SEQ}');

    // 3. Auto-generated SKU on POST /api/inventory (user does not enter SKU manually)
    const skuCreate = await admin.request('POST', '/api/inventory', {
      body: {
        name: 'Glossy A4 Brochure',
        itemType: 'printed_product',
        salesPrice: 25,
        autoGenerateSku: true,
      },
    });
    assert.equal(skuCreate.status, 201, `POST /api/inventory expected 201, got ${skuCreate.status}`);
    assert.match(
      String(skuCreate.json.item.sku),
      /^PRT-P24-015-\d{4,}$/,
      `Created item SKU "${skuCreate.json.item.sku}" should match PRT-P24-015-*`
    );
    console.log(`  [PASS] Auto-generated SKU on item creation: ${skuCreate.json.item.sku}`);

    // 4. Create customer & invoice, verify invoiceNumber & statement recordId/recordType
    const { districtId: unDistrictId, zoneId: unZoneId } = await srv.db.withCompanyDb(1, async tx => {
      const d = await tx.query<{ id: number }>(
        `INSERT INTO school_districts (company_id, code, name, region)
         VALUES ($1, 'LLW-UN', 'Lilongwe UN', 'Central') RETURNING id`,
        [1]
      );
      const did = Number(d.rows[0].id);
      const z = await tx.query<{ id: number }>(
        `INSERT INTO school_zones (company_id, district_id, code, name)
         VALUES ($1, $2, 'LLW-UN-Z1', 'Lilongwe UN Zone') RETURNING id`,
        [1, did]
      );
      return { districtId: did, zoneId: Number(z.rows[0].id) };
    });

    const custRes = await admin.request('POST', '/api/customers', {
      body: {
        name: 'Statement Link College',
        companyName: 'Statement Link College',
        customerType: 'school',
        districtId: unDistrictId,
        zoneId: unZoneId,
      },
    });
    assert.equal(custRes.status, 201, `POST customer expected 201, got ${custRes.status}`);
    const custId = Number(custRes.json.customer.id);

    const invRes = await admin.request('POST', '/api/invoices', {
      body: {
        customerId: custId,
        invoiceDate: '2026-06-15',
        dueDate: '2026-07-15',
        lines: [{ description: 'Prospectus Print Run', quantity: '10', rate: '150' }],
      },
    });
    assert.equal(invRes.status, 201, `POST invoice expected 201, got ${invRes.status}`);
    const inv = invRes.json.invoice;
    assert.match(
      String(inv.invoiceNumber),
      /^INV-P24-015-\d{4,}$/,
      `Created invoiceNumber "${inv.invoiceNumber}" should match INV-P24-015-*`
    );

    const stmtRes = await admin.request(
      'GET',
      `/api/customers/${custId}/statement?periodStart=2026-06-01&periodEnd=2026-06-30`
    );
    assert.equal(stmtRes.status, 200, 'GET customer statement expected 200');
    const line = (stmtRes.json.statement.lines || []).find(
      (l: any) => l.number === inv.invoiceNumber
    );
    assert.ok(line, 'Customer statement should include newly created invoice line');
    assert.equal(Number(line.recordId), Number(inv.id), 'Statement line must expose recordId');
    assert.equal(line.recordType, 'Invoice', 'Statement line must expose recordType');
    console.log(
      `  [PASS] Created invoice ${inv.invoiceNumber} and verified statement line recordId=${line.recordId}`
    );

    // 5. Clearing unifiedDesign restores legacy {PREFIX}-{SEQ} format
    const clearUpd = await admin.request('PUT', '/api/settings/sections/documentNumbering', {
      body: { unifiedDesign: '' },
    });
    assert.equal(clearUpd.status, 200);
    const legacyNext = await admin.request('GET', '/api/next-number?scope=invoice');
    assert.equal(legacyNext.status, 200);
    assert.match(String(legacyNext.json.number), /^INV-\d+$/);
    console.log(`  [PASS] Clearing unifiedDesign restores legacy numbering (${legacyNext.json.number})`);

    console.log('\n✅ All Unified Numbering tests passed!');
  } finally {
    await srv.close();
  }
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
