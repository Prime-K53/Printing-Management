import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

async function buildWorkbookBase64(sheetName: string, rows: Array<Array<string | number>>): Promise<string> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  for (const r of rows) ws.addRow(r);
  const ab = await wb.xlsx.writeBuffer();
  return Buffer.from(ab as ArrayBuffer).toString('base64');
}

async function readWorkbookSheet(buf: Buffer, index = 1): Promise<{ name: string; rows: string[][] }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
  const ws = wb.getWorksheet(index);
  assert.ok(ws, `Expected worksheet at index ${index}`);
  const out: string[][] = [];
  ws.eachRow(row => {
    const vals: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      vals[col - 1] = cell.text ?? String(cell.value ?? '');
    });
    out.push(vals);
  });
  return { name: ws.name, rows: out };
}

async function main() {
  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-excel-master-'));
  const cfg = {
    ...loadServerConfig(),
    nodeEnv: 'test',
    isProduction: false,
    attachmentsDir: tmpAttachDir,
  };
  const db = await createServerDatabase(cfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  let cookies: Record<string, string> = {};

  function cookieHeader() {
    return Object.entries(cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  function captureCookies(res: Response) {
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    const fallback = res.headers.get('set-cookie');
    const all = setCookies.length > 0 ? setCookies : fallback ? [fallback] : [];
    for (const raw of all) {
      const pair = raw.split(';')[0];
      const eq = pair.indexOf('=');
      if (eq > 0) {
        cookies[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
      }
    }
  }

  async function requestJson(method: string, pathname: string, body?: unknown) {
    const csrf = cookies['pms_csrf'] || cookies['csrf_token'] || '';
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(cookieHeader() ? { Cookie: cookieHeader() } : {}),
        ...(csrf ? { 'x-csrf-token': csrf } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    captureCookies(res);
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, json, text, headers: res.headers };
  }

  async function requestBuffer(pathname: string) {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method: 'GET',
      headers: cookieHeader() ? { Cookie: cookieHeader() } : {},
    });
    captureCookies(res);
    const ab = await res.arrayBuffer();
    return { status: res.status, buf: Buffer.from(ab), headers: res.headers };
  }

  try {
    // 1. Unauthenticated access must return 401
    const unauth = await requestBuffer('/api/excel/customers/export');
    assert.equal(unauth.status, 401, 'Unauthenticated Excel export must be rejected with 401');

    // 2. Login as admin
    const login = await requestJson('POST', '/api/auth/login', {
      identifier: 'admin',
      password: 'PrintingAdmin#2026',
    });
    assert.equal(login.status, 200, `Login failed: ${login.text}`);

    // 3. Download templates for all 6 importable entities
    for (const entity of ['customers', 'vendors', 'inventory', 'accounts', 'journals', 'exams'] as const) {
      const tpl = await requestBuffer(`/api/excel/${entity}/template`);
      assert.equal(tpl.status, 200, `Template download failed for ${entity}`);
      assert.equal(tpl.buf[0], 0x50);
      assert.equal(tpl.buf[1], 0x4b);
      assert.equal(tpl.headers.get('x-content-type-options'), 'nosniff');
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(tpl.buf as unknown as ExcelJS.Buffer);
      assert.ok(wb.worksheets.length >= 2, `Expected data + Instructions sheets for ${entity}`);
      assert.ok(
        wb.worksheets.some(w => w.name.toLowerCase() === 'instructions'),
        `Missing Instructions sheet for ${entity}`
      );
    }

    // Export-only entities must reject template / preview / import with 400
    for (const roEntity of ['invoices', 'bills'] as const) {
      const roTpl = await requestBuffer(`/api/excel/${roEntity}/template`);
      assert.equal(roTpl.status, 400, `Expected 400 template rejection for export-only ${roEntity}`);
      const roExp = await requestBuffer(`/api/excel/${roEntity}/export`);
      assert.equal(roExp.status, 200, `Expected 200 export for ${roEntity}`);
      assert.equal(roExp.buf[0], 0x50);
      assert.equal(roExp.buf[1], 0x4b);
    }

    // 4. Reject non-.xlsx payload (invalid magic bytes)
    const badFile = await requestJson('POST', '/api/excel/customers/preview', {
      fileName: 'fake.xlsx',
      base64: Buffer.from('not a real zip workbook').toString('base64'),
      duplicateMode: 'skip',
    });
    assert.ok(badFile.status >= 400 && badFile.status < 500, `Expected 4xx for bad file, got ${badFile.status}`);

    // 5. Customers: preview + import (create, invalid row isolation, formula injection check on export)
    const custB64 = await buildWorkbookBase64('Customers', [
      ['Customer Code', 'Company Name', 'Contact Name', 'Email', 'Phone', 'Payment Terms', 'Credit Limit'],
      ['XLS-CUST-001', 'Blantyre Press Ltd', '=SUM(1+1)', 'orders@blantyrepress.mw', '+265991000111', 'Net 30', 500000],
      ['XLS-CUST-BAD', '', 'No Company', 'not-an-email', '', 'Net 15', -10],
    ]);

    const custPrev = await requestJson('POST', '/api/excel/customers/preview', {
      fileName: 'customers.xlsx',
      base64: custB64,
      duplicateMode: 'skip',
    });
    assert.equal(custPrev.status, 200, `Customer preview failed: ${custPrev.text}`);
    assert.equal(custPrev.json.preview.createCount, 1);
    assert.equal(custPrev.json.preview.errorCount, 1);

    const custImp = await requestJson('POST', '/api/excel/customers/import', {
      fileName: 'customers.xlsx',
      base64: custB64,
      duplicateMode: 'skip',
    });
    assert.equal(custImp.status, 200, `Customer import failed: ${custImp.text}`);
    assert.equal(custImp.json.result.created, 1);
    assert.equal(custImp.json.result.failed, 1);

    // Re-import in skip mode -> skipped: 1
    const custSkip = await requestJson('POST', '/api/excel/customers/import', {
      fileName: 'customers.xlsx',
      base64: custB64,
      duplicateMode: 'skip',
    });
    assert.equal(custSkip.status, 200);
    assert.equal(custSkip.json.result.skipped, 1);
    assert.equal(custSkip.json.result.created, 0);

    // Re-import in update mode -> updated: 1
    const custUpdB64 = await buildWorkbookBase64('Customers', [
      ['Customer Code', 'Company Name', 'Contact Name', 'Email', 'Phone', 'Payment Terms'],
      ['XLS-CUST-001', 'Blantyre Press Ltd', '=SUM(1+1)', 'orders@blantyrepress.mw', '+265991000222', 'Net 45'],
    ]);
    const custUpd = await requestJson('POST', '/api/excel/customers/import', {
      fileName: 'customers-update.xlsx',
      base64: custUpdB64,
      duplicateMode: 'update',
    });
    assert.equal(custUpd.status, 200, `Customer update failed: ${custUpd.text}`);
    assert.equal(custUpd.json.result.updated, 1);

    // Export customers & verify formula injection neutralization
    const custExp = await requestBuffer('/api/excel/customers/export');
    assert.equal(custExp.status, 200);
    const custSheet = await readWorkbookSheet(custExp.buf, 1);
    const importedCustRow = custSheet.rows.find(r => r.some(c => c.includes('Blantyre Press Ltd')));
    assert.ok(importedCustRow, 'Exported workbook should contain imported customer Blantyre Press Ltd');
    const contactCell = importedCustRow.find(c => c.includes('SUM(1+1)'));
    assert.ok(contactCell, 'Expected contact name cell in exported row');
    assert.ok(
      contactCell.startsWith("'="),
      `Formula injection must be neutralized with leading quote, got: ${JSON.stringify(contactCell)}`
    );

    // 6. Vendors: create + update + export
    const vendB64 = await buildWorkbookBase64('Vendors', [
      ['Vendor Code', 'Company Name', 'Contact Name', 'Email', 'Phone', 'Category', 'Payment Terms'],
      ['XLS-VEND-001', 'Lilongwe Paper Mills', 'Chisomo Banda', 'sales@lpm.mw', '+265888111222', 'goods', 'Net 30'],
    ]);
    const vendImp = await requestJson('POST', '/api/excel/vendors/import', {
      fileName: 'vendors.xlsx',
      base64: vendB64,
      duplicateMode: 'skip',
    });
    assert.equal(vendImp.status, 200, `Vendor import failed: ${vendImp.text}`);
    assert.equal(vendImp.json.result.created, 1);

    const vendUpd = await requestJson('POST', '/api/excel/vendors/import', {
      fileName: 'vendors.xlsx',
      base64: vendB64,
      duplicateMode: 'update',
    });
    assert.equal(vendUpd.status, 200, `Vendor update failed: ${vendUpd.text}`);
    assert.equal(vendUpd.json.result.updated, 1);

    const vendExp = await requestBuffer('/api/excel/vendors/export');
    assert.equal(vendExp.status, 200);
    const vendSheet = await readWorkbookSheet(vendExp.buf, 1);
    assert.ok(
      vendSheet.rows.some(r => r.some(c => c.includes('Lilongwe Paper Mills'))),
      'Exported vendors should contain Lilongwe Paper Mills'
    );

    // 7. Inventory: create stocked item with opening stock + service item, update ignores onHand
    const invB64 = await buildWorkbookBase64('Inventory', [
      [
        'SKU',
        'Name',
        'Item Type',
        'Category',
        'Purchase Unit',
        'Usage Unit',
        'Conversion Factor',
        'Unit Cost',
        'Sales Price',
        'On Hand',
        'Reorder Point',
      ],
      ['XLS-RM-001', 'A3 Glossy 150gsm', 'raw_material', 'Paper', 'Ream', 'Sheet', 500, 12.5, 999, 1000, 200],
      ['XLS-PAPER-001', 'A4 Bond 80gsm Exam', 'raw_material', 'Paper', 'Ream', 'Sheet', 500, 18, 0, 5000, 500],
      ['XLS-TONER-001', 'Black Copier Toner', 'raw_material', 'Toner', 'Cartridge', 'Page', 10000, 150, 0, 20000, 2000],
      ['XLS-SRV-001', 'Lamination Service', 'printing_service', 'Finishing', 'Unit', 'Unit', 1, 5, 25, 0, 0],
    ]);
    const invImp = await requestJson('POST', '/api/excel/inventory/import', {
      fileName: 'inventory.xlsx',
      base64: invB64,
      duplicateMode: 'skip',
    });
    assert.equal(invImp.status, 200, `Inventory import failed: ${invImp.text}`);
    assert.equal(invImp.json.result.created, 4, `Expected 4 inventory items created: ${JSON.stringify(invImp.json)}`);

    // Update XLS-RM-001 with different On Hand (should keep 1000!)
    const invUpdB64 = await buildWorkbookBase64('Inventory', [
      ['SKU', 'Name', 'Item Type', 'Unit Cost', 'Sales Price', 'On Hand'],
      ['XLS-RM-001', 'A3 Glossy 150gsm Premium', 'raw_material', 15, 500, 99999],
    ]);
    const invUpd = await requestJson('POST', '/api/excel/inventory/import', {
      fileName: 'inventory-upd.xlsx',
      base64: invUpdB64,
      duplicateMode: 'update',
    });
    assert.equal(invUpd.status, 200, `Inventory update failed: ${invUpd.text}`);
    assert.equal(invUpd.json.result.updated, 1);

    const invExp = await requestBuffer('/api/excel/inventory/export');
    assert.equal(invExp.status, 200, `Inventory export failed with ${invExp.status}`);
    const invSheet = await readWorkbookSheet(invExp.buf, 1);
    const invHeader = invSheet.rows[0] || [];
    const rmRow = invSheet.rows.find(r => r.some(c => c.includes('XLS-RM-001')));
    assert.ok(rmRow, 'Exported inventory should contain XLS-RM-001');
    const colIdx = (needle: string) => invHeader.findIndex(h => h.toLowerCase().includes(needle));
    const nameIdx = colIdx('name');
    const onHandIdx = colIdx('on hand');
    const salesIdx = colIdx('sales');
    assert.equal(rmRow[nameIdx], 'A3 Glossy 150gsm Premium');
    assert.equal(
      Number(String(rmRow[onHandIdx]).replace(/,/g, '')),
      1000,
      'Import update must NOT overwrite existing on_hand'
    );
    assert.equal(
      Number(String(rmRow[salesIdx]).replace(/,/g, '')),
      0,
      'Raw material sales_price must remain 0'
    );

    // 8. Chart of Accounts: create, parentCode resolution, invalid type isolation, update, export
    const acctB64 = await buildWorkbookBase64('Chart of Accounts', [
      ['Code', 'Account Name', 'Account Type', 'Parent Code', 'Description'],
      ['9100', 'Excel Test Expense', 'Expense', '', 'Top level expense'],
      ['9101', 'Excel Sub Expense', 'Expense', '9100', 'Child expense'],
      ['9102', 'Excel Clearing Asset', 'OtherCurrentAsset', '', 'Balancing asset account'],
      ['9199', 'Bad Type Account', 'NotAType', '', 'Should fail validation'],
    ]);
    const acctPrev = await requestJson('POST', '/api/excel/accounts/preview', {
      fileName: 'accounts.xlsx',
      base64: acctB64,
      duplicateMode: 'skip',
    });
    assert.equal(acctPrev.status, 200, `Accounts preview failed: ${acctPrev.text}`);
    assert.equal(acctPrev.json.preview.createCount, 3);
    assert.equal(acctPrev.json.preview.errorCount, 1);

    const acctImp = await requestJson('POST', '/api/excel/accounts/import', {
      fileName: 'accounts.xlsx',
      base64: acctB64,
      duplicateMode: 'skip',
    });
    assert.equal(acctImp.status, 200, `Accounts import failed: ${acctImp.text}`);
    assert.equal(acctImp.json.result.created, 3);
    assert.equal(acctImp.json.result.failed, 1);

    const acctUpdB64 = await buildWorkbookBase64('Chart of Accounts', [
      ['Code', 'Account Name', 'Account Type', 'Description'],
      ['9100', 'Excel Test Expense Renamed', 'Expense', 'Updated description'],
    ]);
    const acctUpd = await requestJson('POST', '/api/excel/accounts/import', {
      fileName: 'accounts-upd.xlsx',
      base64: acctUpdB64,
      duplicateMode: 'update',
    });
    assert.equal(acctUpd.status, 200, `Accounts update failed: ${acctUpd.text}`);
    assert.equal(acctUpd.json.result.updated, 1);

    const acctExp = await requestBuffer('/api/excel/accounts/export');
    assert.equal(acctExp.status, 200);
    const acctSheet = await readWorkbookSheet(acctExp.buf, 1);
    assert.ok(
      acctSheet.rows.some(r => r.some(c => c.includes('Excel Test Expense Renamed'))),
      'Exported accounts should contain renamed account 9100'
    );

    // 9. Journal Entries: grouped balanced import, unbalanced rejection, duplicate skip, export
    const todayStr = new Date().toISOString().slice(0, 10);
    const jvB64 = await buildWorkbookBase64('Journal Entries', [
      ['Txn Date', 'Reference', 'Description', 'Account Code', 'Line Description', 'Debit', 'Credit', 'Basis'],
      [todayStr, 'JV-XLS-001', 'Excel Balanced Journal', '9100', 'Debit line', 12500, 0, 'both'],
      [todayStr, 'JV-XLS-001', 'Excel Balanced Journal', '9102', 'Credit line', 0, 12500, 'both'],
      [todayStr, 'JV-XLS-BAD', 'Unbalanced Journal', '9100', 'Only debit', 5000, 0, 'both'],
      [todayStr, 'JV-XLS-BAD', 'Unbalanced Journal', '9102', 'Mismatched credit', 0, 4000, 'both'],
    ]);
    const jvPrev = await requestJson('POST', '/api/excel/journals/preview', {
      fileName: 'journals.xlsx',
      base64: jvB64,
      duplicateMode: 'skip',
    });
    assert.equal(jvPrev.status, 200, `Journal preview failed: ${jvPrev.text}`);
    assert.equal(jvPrev.json.preview.createCount, 1);
    assert.equal(jvPrev.json.preview.errorCount, 1);

    const jvImp = await requestJson('POST', '/api/excel/journals/import', {
      fileName: 'journals.xlsx',
      base64: jvB64,
      duplicateMode: 'skip',
    });
    assert.equal(jvImp.status, 200, `Journal import failed: ${jvImp.text}`);
    assert.equal(jvImp.json.result.created, 1);
    assert.equal(jvImp.json.result.failed, 1);

    const jvReimp = await requestJson('POST', '/api/excel/journals/import', {
      fileName: 'journals.xlsx',
      base64: jvB64,
      duplicateMode: 'skip',
    });
    assert.equal(jvReimp.status, 200);
    assert.equal(jvReimp.json.result.skipped, 1);
    assert.equal(jvReimp.json.result.created, 0);

    const jvExp = await requestBuffer('/api/excel/journals/export');
    assert.equal(jvExp.status, 200);
    const jvSheet = await readWorkbookSheet(jvExp.buf, 1);
    assert.ok(
      jvSheet.rows.some(r => r.some(c => c.includes('JV-XLS-001'))),
      'Exported journals should contain JV-XLS-001'
    );

    // 10. Examinations: grouped class batch + multi-paper import, duplicate skip, export
    const examB64 = await buildWorkbookBase64('Examinations', [
      [
        'School Code',
        'School Name',
        'Assessment Name',
        'Class Name',
        'Learners',
        'Price / Learner',
        'Due Date',
        'Priority',
        'Subject Name',
        'Pages',
        'Copies',
        'Print Side',
        'Binding',
        'Paper SKU',
        'Toner SKU',
      ],
      [
        'XLS-CUST-001',
        'Blantyre Press Ltd',
        'Excel Term 1 Exams',
        'Form 3',
        80,
        3500,
        todayStr,
        'normal',
        'Mathematics',
        6,
        80,
        'Duplex',
        'Stapled',
        'XLS-PAPER-001',
        'XLS-TONER-001',
      ],
      [
        'XLS-CUST-001',
        'Blantyre Press Ltd',
        'Excel Term 1 Exams',
        'Form 3',
        80,
        3500,
        todayStr,
        'normal',
        'Physics',
        4,
        85,
        'Duplex',
        'Stapled',
        'XLS-PAPER-001',
        'XLS-TONER-001',
      ],
    ]);
    const examPrev = await requestJson('POST', '/api/excel/exams/preview', {
      fileName: 'exams.xlsx',
      base64: examB64,
      duplicateMode: 'skip',
    });
    assert.equal(examPrev.status, 200, `Exam preview failed: ${examPrev.text}`);
    assert.equal(examPrev.json.preview.createCount, 1);

    const examImp = await requestJson('POST', '/api/excel/exams/import', {
      fileName: 'exams.xlsx',
      base64: examB64,
      duplicateMode: 'skip',
    });
    assert.equal(examImp.status, 200, `Exam import failed: ${examImp.text}`);
    assert.equal(examImp.json.result.created, 1, `Exam import errors: ${JSON.stringify(examImp.json)}`);

    const examSkip = await requestJson('POST', '/api/excel/exams/import', {
      fileName: 'exams.xlsx',
      base64: examB64,
      duplicateMode: 'skip',
    });
    assert.equal(examSkip.status, 200);
    assert.equal(examSkip.json.result.skipped, 1);

    const examExp = await requestBuffer('/api/excel/exams/export');
    assert.equal(examExp.status, 200);
    const examSheet = await readWorkbookSheet(examExp.buf, 1);
    assert.ok(
      examSheet.rows.some(r => r.some(c => c.includes('Excel Term 1 Exams'))),
      'Exported exams should contain Excel Term 1 Exams'
    );

    console.log('ALL EXCEL MASTER DATA TESTS PASSED');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(tmpAttachDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
