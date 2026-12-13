import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import {
  getBillPaymentWorkspace,
  getBillWorkspace,
  getCreditMemoWorkspace,
  getDeliveryNoteWorkspace,
  getGoodsReceiptWorkspace,
  getJournalEntryWorkspace,
  getPurchaseRequisitionWorkspace,
  getVendorCreditWorkspace,
  getWorkOrderWorkspace,
} from '../../src/server/services/extendedDocumentWorkspaceService.ts';

async function expect404(fn: () => Promise<any>, label: string) {
  let caught: any = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `Expected 404 for ${label}, but succeeded`);
  const code = caught?.statusCode ?? caught?.status;
  assert.equal(code, 404, `Expected 404 for ${label}, got ${code}: ${caught?.message}`);
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-extdocws-'));
  const baseCfg = loadServerConfig();
  const db = await createServerDatabase(
    { ...baseCfg, nodeEnv: 'test', isProduction: false, attachmentsDir: tmpDir },
    { inMemory: true, seedDemo: true }
  );
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>((resolve) => {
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
    return { status: res.status, json, text, cookie: c || cookie || '' };
  }

  try {
    // 1. Unauthenticated 401 checks on all 8 new workspace endpoints
    const endpoints = [
      '/api/bills/1/workspace',
      '/api/goods-receipts/1/workspace',
      '/api/bill-payments/1/workspace',
      '/api/requisitions/1/workspace',
      '/api/vendor-credits/1/workspace',
      '/api/credit-memos/1/workspace',
      '/api/work-orders/1/workspace',
      '/api/journals/1/workspace',
      '/api/delivery/notes/1/workspace',
    ];
    for (const url of endpoints) {
      const r = await req('GET', url);
      assert.equal(r.status, 401, `expected 401 for unauthenticated GET ${url}, got ${r.status}`);
    }

    // Login as seeded admin
    const login = await req('POST', '/api/auth/login', {
      identifier: 'admin',
      password: 'PrintingAdmin#2026',
    });
    assert.equal(login.status, 200, `admin login failed: ${login.text}`);
    const cookie = login.cookie;
    const activeCompanyId = Number(login.json?.activeCompany?.id ?? 1);
    const otherCompanyId = activeCompanyId + 9999;

    // 2. Invalid ID 400 checks
    const badId = await req('GET', '/api/bills/not-a-number/workspace', undefined, cookie);
    assert.equal(badId.status, 400, `expected 400 for invalid id, got ${badId.status}`);
    const badDnId = await req('GET', '/api/delivery/notes/abc/workspace', undefined, cookie);
    assert.equal(badDnId.status, 400, `expected 400 for invalid delivery note id, got ${badDnId.status}`);

    // Fetch reference accounts, customers, vendors
    const [acctRes, custRes, vendRes] = await Promise.all([
      req('GET', '/api/accounts', undefined, cookie),
      req('GET', '/api/customers', undefined, cookie),
      req('GET', '/api/vendors', undefined, cookie),
    ]);
    assert.equal(acctRes.status, 200);
    assert.equal(custRes.status, 200);
    assert.equal(vendRes.status, 200);

    const accounts: any[] = acctRes.json?.accounts ?? [];
    const bankAccount =
      accounts.find((a) => String(a.account_type || '').toLowerCase() === 'bank') ||
      accounts.find((a) => /bank|cash/i.test(String(a.name)));
    const expenseAccount = accounts.find((a) => String(a.account_type || '').toLowerCase() === 'expense');
    assert.ok(bankAccount, 'need seeded bank account');
    assert.ok(expenseAccount, 'need seeded expense account');

    const customers: any[] = custRes.json?.customers ?? [];
    const vendors: any[] = vendRes.json?.vendors ?? [];
    assert.ok(customers.length > 0, 'need seeded customer');
    assert.ok(vendors.length > 0, 'need seeded vendor');
    const customerId = Number(customers[0].id);
    const vendorId = Number(vendors[0].id);

    const today = new Date().toISOString().slice(0, 10);

    // 3. Purchase Requisition workspace (non-posting)
    const prCreate = await req(
      'POST',
      '/api/requisitions',
      {
        reqDate: today,
        neededByDate: today,
        demandSource: 'manual',
        notes: 'Test stock replenishment',
        lines: [
          {
            description: 'Bond Paper 80gsm Ream',
            quantity: 10,
            estimatedUnitCost: 5000,
            preferredVendorId: vendorId,
          },
        ],
      },
      cookie
    );
    assert.equal(prCreate.status, 201, `PR create failed: ${prCreate.text}`);
    const reqId = Number(prCreate.json?.requisition?.id);
    assert.ok(reqId > 0);

    const prWsRes = await req('GET', `/api/requisitions/${reqId}/workspace`, undefined, cookie);
    assert.equal(prWsRes.status, 200, `PR workspace failed: ${prWsRes.text}`);
    assert.equal(prWsRes.json.workspace.requisition.id, reqId);
    assert.equal(prWsRes.json.workspace.totals.estimatedTotal, '50000.0000');
    assert.equal(prWsRes.json.workspace.permissions.canApprove, true);

    // 4. PO + Partial GRN + Bill (with 3-way match discrepancy) + Bill Payment Voucher
    const poCreate = await req(
      'POST',
      '/api/purchase-orders',
      {
        vendorId,
        poDate: today,
        expectedDate: today,
        lines: [
          {
            accountId: Number(expenseAccount.id),
            description: 'Glossy Art Paper 150gsm',
            quantity: 10,
            rate: 10000,
          },
        ],
      },
      cookie
    );
    assert.equal(poCreate.status, 201, `PO create failed: ${poCreate.text}`);
    const poId = Number(poCreate.json?.purchaseOrder?.id);
    const poLineId = Number(poCreate.json?.purchaseOrder?.lines?.[0]?.id);
    assert.ok(poId > 0 && poLineId > 0);

    // Insert partial GRN (received 4 of 10) directly to guarantee exact partial state
    const grId = await db.withCompanyDb(activeCompanyId, async (tx) => {
      const gRes = await tx.query<any>(
        `INSERT INTO goods_receipts (company_id, receipt_number, purchase_order_id, vendor_id, receipt_date, status, notes)
         VALUES ($1, $2, $3, $4, $5, 'received', 'Partial delivery batch 1')
         RETURNING id`,
        [activeCompanyId, `GRN-TEST-${Date.now()}`, poId, vendorId, today]
      );
      const id = Number(gRes.rows[0].id);
      await tx.query(
        `INSERT INTO goods_receipt_lines (company_id, goods_receipt_id, po_line_id, description, quantity_received, unit_cost)
         VALUES ($1, $2, $3, 'Glossy Art Paper 150gsm', 4, 10000)`,
        [activeCompanyId, id, poLineId]
      );
      await tx.query(
        `UPDATE purchase_order_lines SET received_qty = 4 WHERE company_id = $1 AND id = $2`,
        [activeCompanyId, poLineId]
      );
      return id;
    });

    const grWsRes = await req('GET', `/api/goods-receipts/${grId}/workspace`, undefined, cookie);
    assert.equal(grWsRes.status, 200, `GRN workspace failed: ${grWsRes.text}`);
    assert.equal(grWsRes.json.workspace.goodsReceipt.immutable, true);
    assert.equal(grWsRes.json.workspace.lines[0].quantityOrdered, '10.0000');
    assert.equal(grWsRes.json.workspace.lines[0].quantityReceivedThisNote, '4.0000');
    assert.equal(grWsRes.json.workspace.lines[0].quantityRemaining, '6.0000');

    // Create Bill billing qty 6 (excess over GRN 4) linked to PO line -> triggers 3-way match discrepancy
    const billCreate = await req(
      'POST',
      '/api/bills',
      {
        vendorId,
        purchaseOrderId: poId,
        billDate: today,
        dueDate: today,
        lines: [
          {
            accountId: Number(expenseAccount.id),
            poLineId,
            description: 'Glossy Art Paper 150gsm',
            quantity: 6,
            unitCost: 10000,
            amount: 60000,
          },
        ],
      },
      cookie
    );
    assert.equal(billCreate.status, 201, `Bill create failed: ${billCreate.text}`);
    const billId = Number(billCreate.json?.bill?.id ?? billCreate.json?.id);
    assert.ok(billId > 0);

    const billWsRes = await req('GET', `/api/bills/${billId}/workspace`, undefined, cookie);
    assert.equal(billWsRes.status, 200, `Bill workspace failed: ${billWsRes.text}`);
    assert.equal(billWsRes.json.workspace.bill.id, billId);
    assert.equal(billWsRes.json.workspace.totals.total, '60000.0000');
    assert.ok(
      billWsRes.json.workspace.threeWayMatch.discrepancyCount >= 1,
      'expected 3-way match discrepancy when billing 6 against GRN 4'
    );

    // Record Bill Payment Voucher (partial 25,000)
    const bpCreate = await req(
      'POST',
      '/api/bill-payments',
      {
        vendorId,
        paymentDate: today,
        bankAccountId: Number(bankAccount.id),
        amount: 25000,
        checkNumber: 'CHK-9001',
        allocations: [{ billId, amount: 25000 }],
      },
      cookie
    );
    assert.equal(bpCreate.status, 201, `Bill payment failed: ${bpCreate.text}`);
    const bpId = Number(bpCreate.json?.payment?.id ?? bpCreate.json?.billPayment?.id ?? bpCreate.json?.id);
    assert.ok(bpId > 0);

    const bpWsRes = await req('GET', `/api/bill-payments/${bpId}/workspace`, undefined, cookie);
    assert.equal(bpWsRes.status, 200, `Bill payment workspace failed: ${bpWsRes.text}`);
    assert.equal(bpWsRes.json.workspace.payment.immutable, true);
    assert.equal(bpWsRes.json.workspace.payment.direction, 'outgoing');
    assert.equal(bpWsRes.json.workspace.totals.allocatedTotal, '25000.0000');
    assert.equal(bpWsRes.json.workspace.allocations.length, 1);

    // 5. Customer Credit Memo workspace
    const cmCreate = await req(
      'POST',
      '/api/credit-memos',
      {
        customerId,
        creditDate: today,
        memo: 'Damaged print copies allowance',
        lines: [{ description: 'Print allowance', quantity: 2, rate: 5000 }],
      },
      cookie
    );
    assert.equal(cmCreate.status, 201, `Credit memo create failed: ${cmCreate.text}`);
    const cmId = Number(cmCreate.json?.creditMemo?.id ?? cmCreate.json?.id);
    assert.ok(cmId > 0);

    const cmWsRes = await req('GET', `/api/credit-memos/${cmId}/workspace`, undefined, cookie);
    assert.equal(cmWsRes.status, 200, `Credit memo workspace failed: ${cmWsRes.text}`);
    assert.equal(cmWsRes.json.workspace.creditNote.immutable, true);
    assert.equal(cmWsRes.json.workspace.totals.remainingCredit, '10000.0000');

    // 6. Supplier Vendor Credit workspace
    const vcCreate = await req(
      'POST',
      '/api/vendor-credits',
      {
        vendorId,
        creditDate: today,
        memo: 'Short-shipped reams credit',
        lines: [
          {
            accountId: Number(expenseAccount.id),
            description: 'Returned damaged ream',
            quantity: 1,
            rate: 10000,
          },
        ],
      },
      cookie
    );
    assert.equal(vcCreate.status, 201, `Vendor credit create failed: ${vcCreate.text}`);
    const vcId = Number(vcCreate.json?.vendorCredit?.id ?? vcCreate.json?.id);
    assert.ok(vcId > 0);

    const vcWsRes = await req('GET', `/api/vendor-credits/${vcId}/workspace`, undefined, cookie);
    assert.equal(vcWsRes.status, 200, `Vendor credit workspace failed: ${vcWsRes.text}`);
    assert.equal(vcWsRes.json.workspace.vendorCredit.immutable, true);
    assert.equal(vcWsRes.json.workspace.totals.remainingCredit, '10000.0000');

    // 7. Internal Work Order workspace + cost redaction check
    const woId = await db.withCompanyDb(activeCompanyId, async (tx) => {
      const soRes = await tx.query<any>(
        `INSERT INTO sales_orders (company_id, sales_order_number, customer_id, order_date, due_date, status, currency_code, exchange_rate, subtotal, tax_rate, tax_amount, total)
         VALUES ($1, $2, $3, $4, $4, 'draft', 'MWK', 1, 100000, 0, 0, 100000)
         RETURNING id`,
        [activeCompanyId, `SO-WO-${Date.now()}`, customerId, today]
      );
      const soId = Number(soRes.rows[0].id);
      const solRes = await tx.query<any>(
        `INSERT INTO sales_order_lines (company_id, sales_order_id, line_order, description, quantity, unit_cost, rate, amount, taxable, fulfillment_type)
         VALUES ($1, $2, 1, 'School Exercise Books', 500, 120, 200, 100000, false, 'stock')
         RETURNING id`,
        [activeCompanyId, soId]
      );
      const solId = Number(solRes.rows[0].id);

      const itemRes = await tx.query<any>(
        `SELECT id FROM inventory_items WHERE company_id = $1 LIMIT 1`,
        [activeCompanyId]
      );
      const itemId = itemRes.rows[0] ? Number(itemRes.rows[0].id) : null;

      let pjId: number | null = null;
      if (itemId) {
        const pjRes = await tx.query<any>(
          `INSERT INTO printing_jobs (company_id, job_number, job_type, customer_id, customer_name, title, pages, copies, print_side, sheets_used, impressions_used, paper_cost, toner_cost, extra_cost, manual_selling_price, job_date, status)
           VALUES ($1, $2, 'exam_batch', $3, 'Test School', 'Exercise Books Batch', 0, 0, 'Duplex', 0, 0, 0, 0, 0, 0, $4::DATE, 'queued')
           RETURNING id`,
          [activeCompanyId, `PJ-WO-${Date.now()}`, customerId, today]
        );
        pjId = Number(pjRes.rows[0].id);
        await tx.query(
          `INSERT INTO job_material_requirements
             (company_id, printing_job_id, raw_material_item_id, material_role, planned_usage_qty, reserved_usage_qty, issued_usage_qty, actual_good_usage_qty, planned_unit_cost, planned_total_cost)
           VALUES ($1, $2, $3, 'paper', 20, 20, 0, 0, 4500, 90000)`,
          [activeCompanyId, pjId, itemId]
        );
      }

      const wRes = await tx.query<any>(
        `INSERT INTO work_orders
           (company_id, work_order_number, sales_order_id, sales_order_line_id, customer_id, printing_job_id, item_id, quantity_ordered, quantity_completed, quantity_delivered, status, due_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 500, 150, 0, 'in_production', $8)
         RETURNING id`,
        [activeCompanyId, `WO-TEST-${Date.now()}`, soId, solId, customerId, pjId, itemId, today]
      );
      return Number(wRes.rows[0].id);
    });

    const woWsRes = await req('GET', `/api/work-orders/${woId}/workspace`, undefined, cookie);
    assert.equal(woWsRes.status, 200, `WO workspace failed: ${woWsRes.text}`);
    assert.equal(woWsRes.json.workspace.workOrder.isInternalDocument, true);
    assert.equal(woWsRes.json.workspace.quantities.remainingToProduce, '350.0000');

    // Verify server-side cost redaction when includeCosts is false
    const woRedacted = await db.withCompanyDb(activeCompanyId, (tx) =>
      getWorkOrderWorkspace(tx, activeCompanyId, woId, { includeCosts: false })
    );
    assert.equal(woRedacted.permissions.canReadCosts, false);
    if (woRedacted.materials.length > 0) {
      assert.equal(woRedacted.materials[0].plannedUnitCost, null, 'unit cost must be redacted');
      assert.equal(woRedacted.materials[0].plannedTotalCost, null, 'total cost must be redacted');
    }

    // 8. Journal Entry workspace (balanced, immutable when posted)
    const jeListRes = await req('GET', '/api/journals?limit=5', undefined, cookie);
    assert.equal(jeListRes.status, 200);
    const entries: any[] = jeListRes.json?.entries ?? [];
    assert.ok(entries.length > 0, 'need at least one posted journal entry');
    const jeId = Number(entries[0].id);

    const jeWsRes = await req('GET', `/api/journals/${jeId}/workspace`, undefined, cookie);
    assert.equal(jeWsRes.status, 200, `Journal workspace failed: ${jeWsRes.text}`);
    assert.equal(jeWsRes.json.workspace.journal.isBalanced, true);
    assert.equal(jeWsRes.json.workspace.journal.difference, '0.0000');
    assert.equal(jeWsRes.json.workspace.journal.immutable, true);

    // 9. Delivery Note (POD) workspace
    const dnCreate = await req(
      'POST',
      '/api/delivery/notes',
      {
        customerId,
        dispatchDate: today,
        driverName: 'Peter Phiri',
        vehicleReg: 'LL-4021',
        notes: 'Deliver to main gate',
        deliveryCost: 15000,
        lines: [
          { description: 'Exam Papers Box A', quantityDispatched: 12 },
          { description: 'Answer Sheets Pack', quantityDispatched: 8 },
        ],
      },
      cookie
    );
    assert.equal(dnCreate.status, 201, `Delivery note create failed: ${dnCreate.text}`);
    const dnId = Number(dnCreate.json?.deliveryNote?.id ?? dnCreate.json?.id);
    assert.ok(dnId > 0);

    const dnWsRes = await req('GET', `/api/delivery/notes/${dnId}/workspace`, undefined, cookie);
    assert.equal(dnWsRes.status, 200, `Delivery note workspace failed: ${dnWsRes.text}`);
    assert.equal(dnWsRes.json.workspace.lines.length, 2);
    assert.equal(dnWsRes.json.workspace.totals.totalQuantityDispatched, '20.0000');
    assert.equal(dnWsRes.json.workspace.customer.id, customerId);
    assert.equal(dnWsRes.json.workspace.permissions.canDispatch, true);
    assert.equal(dnWsRes.json.workspace.deliveryNote.immutable, false);

    // 10. Cross-tenant 404 isolation checks across all 9 workspace services
    await db.withCompanyDb(otherCompanyId, async (tx) => {
      await expect404(() => getBillWorkspace(tx, otherCompanyId, billId), 'bill cross-tenant');
      await expect404(() => getGoodsReceiptWorkspace(tx, otherCompanyId, grId), 'grn cross-tenant');
      await expect404(() => getBillPaymentWorkspace(tx, otherCompanyId, bpId), 'bill-payment cross-tenant');
      await expect404(() => getPurchaseRequisitionWorkspace(tx, otherCompanyId, reqId), 'requisition cross-tenant');
      await expect404(() => getCreditMemoWorkspace(tx, otherCompanyId, cmId), 'credit-memo cross-tenant');
      await expect404(() => getVendorCreditWorkspace(tx, otherCompanyId, vcId), 'vendor-credit cross-tenant');
      await expect404(() => getWorkOrderWorkspace(tx, otherCompanyId, woId), 'work-order cross-tenant');
      await expect404(() => getJournalEntryWorkspace(tx, otherCompanyId, jeId), 'journal cross-tenant');
      await expect404(() => getDeliveryNoteWorkspace(tx, otherCompanyId, dnId), 'delivery-note cross-tenant');
    });

    console.log('ALL EXTENDED DOCUMENT WORKSPACE TESTS PASSED (9/9 workspaces + 401 + 400 + redaction + 3-way match + balance + cross-tenant 404)');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
