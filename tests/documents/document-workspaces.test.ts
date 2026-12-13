import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import {
  getExpenseClaimWorkspace,
  getPurchaseOrderWorkspace,
  getReceiptWorkspace,
  getSalesOrderWorkspace,
} from '../../src/server/services/documentWorkspaceService.ts';

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-docws-'));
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
    // 1. Unauthenticated 401 checks on all 4 workspace endpoints
    for (const url of [
      '/api/payments/1/workspace',
      '/api/sales-orders/1/workspace',
      '/api/purchase-orders/1/workspace',
      '/api/expenses/claims/1/workspace',
    ]) {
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

    // Fetch reference accounts, customers, vendors
    const [acctRes, custRes, vendRes] = await Promise.all([
      req('GET', '/api/accounts', undefined, cookie),
      req('GET', '/api/customers', undefined, cookie),
      req('GET', '/api/vendors', undefined, cookie),
    ]);
    assert.equal(acctRes.status, 200);
    assert.equal(custRes.status, 200);
    assert.equal(vendRes.status, 200);

    const accounts: any[] = acctRes.json?.accounts ?? acctRes.json ?? [];
    const bankAccount =
      accounts.find((a) => String(a.account_type || a.accountType || a.type).toLowerCase() === 'bank') ||
      accounts.find((a) => /bank|cash/i.test(String(a.name)));
    const expenseAccount =
      accounts.find((a) => String(a.account_type || a.accountType || a.type).toLowerCase() === 'expense') ||
      accounts.find((a) => /expense|office|fuel|travel/i.test(String(a.name)));
    assert.ok(bankAccount?.id, 'expected seeded bank account');
    assert.ok(expenseAccount?.id, 'expected seeded expense account');

    const customers: any[] = custRes.json?.customers ?? custRes.json ?? [];
    const customer = customers[0];
    assert.ok(customer?.id, 'expected seeded customer');

    const vendors: any[] = vendRes.json?.vendors ?? vendRes.json ?? [];
    const vendor = vendors[0];
    assert.ok(vendor?.id, 'expected seeded vendor');

    const today = new Date().toISOString().slice(0, 10);

    // =========================================================================
    // 2. RECEIPT DETAILS WORKSPACE
    // =========================================================================
    const inv1Res = await req(
      'POST',
      '/api/invoices',
      {
        customerId: customer.id,
        invoiceDate: today,
        dueDate: today,
        taxRate: '0',
        lines: [{ description: 'Brochure Run A', quantity: '10', rate: '1000', taxable: false }],
      },
      cookie
    );
    assert.ok(inv1Res.status === 200 || inv1Res.status === 201, `inv1 failed: ${inv1Res.text}`);
    const inv1 = inv1Res.json?.invoice ?? inv1Res.json;

    const inv2Res = await req(
      'POST',
      '/api/invoices',
      {
        customerId: customer.id,
        invoiceDate: today,
        dueDate: today,
        taxRate: '0',
        lines: [{ description: 'Brochure Run B', quantity: '5', rate: '2000', taxable: false }],
      },
      cookie
    );
    assert.ok(inv2Res.status === 200 || inv2Res.status === 201, `inv2 failed: ${inv2Res.text}`);
    const inv2 = inv2Res.json?.invoice ?? inv2Res.json;

    // Post partial multi-invoice payment (15,000 received: 6,000 to inv1, 4,000 to inv2, 5,000 unallocated)
    const pmtRes = await req(
      'POST',
      '/api/payments',
      {
        customerId: customer.id,
        paymentDate: today,
        paymentMethod: 'Bank Transfer',
        depositAccountId: bankAccount.id,
        referenceNumber: 'TXN-WS-9001',
        amount: '15000',
        allocations: [
          { invoiceId: inv1.id, amount: '6000' },
          { invoiceId: inv2.id, amount: '4000' },
        ],
      },
      cookie
    );
    assert.ok(pmtRes.status === 200 || pmtRes.status === 201, `payment failed: ${pmtRes.text}`);
    const pmt = pmtRes.json?.payment ?? pmtRes.json;

    const rcpWsRes = await req('GET', `/api/payments/${pmt.id}/workspace`, undefined, cookie);
    assert.equal(rcpWsRes.status, 200, `receipt workspace failed: ${rcpWsRes.text}`);
    const rcpWs = rcpWsRes.json?.workspace ?? rcpWsRes.json;
    assert.equal(rcpWs.receipt.immutable, true);
    assert.equal(rcpWs.receipt.status, 'posted');
    assert.equal(rcpWs.receipt.direction, 'incoming');
    assert.equal(rcpWs.totals.amountReceived, '15000.0000');
    assert.equal(rcpWs.totals.allocatedTotal, '10000.0000');
    assert.equal(rcpWs.totals.unallocatedAmount, '5000.0000');
    assert.equal(rcpWs.totals.linkedInvoicesTotal, '20000.0000');
    assert.equal(rcpWs.allocations.length, 2);
    assert.equal(rcpWs.journal?.isBalanced, true);

    // Void receipt -> verify reversed status & immutable integrity
    const voidRes = await req('POST', `/api/payments/${pmt.id}/void`, { reason: 'Test reversal' }, cookie);
    assert.ok(voidRes.status === 200 || voidRes.status === 201, `void payment failed: ${voidRes.text}`);
    const rcpVoidWsRes = await req('GET', `/api/payments/${pmt.id}/workspace`, undefined, cookie);
    assert.equal(rcpVoidWsRes.status, 200);
    const rcpVoidWs = rcpVoidWsRes.json?.workspace ?? rcpVoidWsRes.json;
    assert.equal(rcpVoidWs.receipt.status, 'reversed');
    assert.equal(rcpVoidWs.receipt.isVoided, true);
    assert.equal(rcpVoidWs.totals.reversedAmount, '15000.0000');
    assert.equal(rcpVoidWs.permissions.canVoid, false);

    // =========================================================================
    // 3. SALES ORDER DETAILS WORKSPACE
    // =========================================================================
    const soId = await db.withCompanyDb(activeCompanyId, async (tx) => {
      const soIns = await tx.query<{ id: number }>(
        `INSERT INTO sales_orders (company_id, sales_order_number, customer_id, order_date, due_date, status, currency_code, exchange_rate, subtotal, tax_rate, tax_amount, total)
         VALUES ($1, 'SO-WS-TEST-01', $2, $3, $3, 'draft', 'MWK', 1, 10000, 0, 0, 10000)
         RETURNING id`,
        [activeCompanyId, customer.id, today]
      );
      const newSoId = Number(soIns.rows[0].id);
      await tx.query(
        `INSERT INTO sales_order_lines (company_id, sales_order_id, line_order, description, quantity, unit_cost, rate, amount, taxable, fulfillment_type)
         VALUES ($1, $2, 1, 'Custom Printed Booklets', 20, 220, 500, 10000, false, 'stock')`,
        [activeCompanyId, newSoId]
      );
      return newSoId;
    });
    assert.ok(soId && soId > 0, 'expected sales order id');

    const soWsRes = await req('GET', `/api/sales-orders/${soId}/workspace`, undefined, cookie);
    assert.equal(soWsRes.status, 200, `SO workspace failed: ${soWsRes.text}`);
    const soWs = soWsRes.json?.workspace ?? soWsRes.json;
    assert.equal(soWs.salesOrder.fulfilmentStatus, 'unfulfilled');
    assert.equal(soWs.salesOrder.invoicingStatus, 'uninvoiced');
    assert.equal(soWs.totals.total, '10000.0000');
    assert.equal(soWs.totals.remainingUninvoiced, '10000.0000');
    assert.equal(soWs.lines.length, 1);

    // Server-side cost redaction check
    const redactedSoWs = await db.withCompanyDb(activeCompanyId, (tx) =>
      getSalesOrderWorkspace(tx, activeCompanyId, soId!, { includeCosts: false })
    );
    assert.equal(redactedSoWs.lines[0].unitCost, null, 'unitCost must be null when includeCosts=false');

    // =========================================================================
    // 4. PURCHASE ORDER DETAILS WORKSPACE + 3-WAY MATCHING
    // =========================================================================
    const rawItemRes = await req(
      'POST',
      '/api/inventory',
      {
        sku: 'DOCWS-PAPER-A4',
        name: 'A4 Bond 80gsm Ream',
        itemType: 'raw_material',
        unitCost: 1000,
        purchaseUnit: 'Ream',
        usageUnit: 'Sheet',
        conversionFactor: 500,
        reorderPoint: 5,
        location: 'Main Store',
        isTaxable: false,
      },
      cookie
    );
    assert.ok(rawItemRes.status === 200 || rawItemRes.status === 201, `item failed: ${rawItemRes.text}`);
    const rawItem = rawItemRes.json?.item ?? rawItemRes.json;

    const poRes = await req(
      'POST',
      '/api/purchase-orders',
      {
        vendorId: vendor.id,
        poDate: today,
        expectedDate: today,
        notes: 'Paper restock test',
        lines: [
          {
            itemId: rawItem.id,
            description: 'A4 Bond 80gsm Ream',
            quantity: '10',
            rate: '1000',
          },
        ],
      },
      cookie
    );
    assert.ok(poRes.status === 200 || poRes.status === 201, `PO failed: ${poRes.text}`);
    const po = poRes.json?.purchaseOrder ?? poRes.json;

    const poWsInitialRes = await req('GET', `/api/purchase-orders/${po.id}/workspace`, undefined, cookie);
    assert.equal(poWsInitialRes.status, 200, `PO workspace failed: ${poWsInitialRes.text}`);
    const poWsInitial = poWsInitialRes.json?.workspace ?? poWsInitialRes.json;
    assert.equal(poWsInitial.purchaseOrder.receiptStatus, 'unreceived');
    assert.equal(poWsInitial.purchaseOrder.billingStatus, 'unbilled');
    assert.equal(poWsInitial.totals.total, '10000.0000');
    const poLineId = poWsInitial.lines[0].id;

    // Seed partial goods receipt (4 of 10 received) and verify independent receipt vs billing status
    await db.withCompanyDb(activeCompanyId, async (tx) => {
      const grIns = await tx.query<{ id: number }>(
        `INSERT INTO goods_receipts (company_id, receipt_number, purchase_order_id, vendor_id, receipt_date, notes)
         VALUES ($1, 'GRN-3WM-TEST', $2, $3, $4, 'First partial delivery')
         RETURNING id`,
        [activeCompanyId, po.id, vendor.id, today]
      );
      const grId = Number(grIns.rows[0].id);
      await tx.query(
        `INSERT INTO goods_receipt_lines (company_id, goods_receipt_id, po_line_id, item_id, description, quantity_received, unit_cost)
         VALUES ($1, $2, $3, $4, 'A4 Bond 80gsm Ream', 4, 1000)`,
        [activeCompanyId, grId, poLineId, rawItem.id]
      );
      await tx.query(
        `UPDATE purchase_order_lines SET received_qty = 4 WHERE company_id = $1 AND id = $2`,
        [activeCompanyId, poLineId]
      );
    });

    const poWsAfterGrRes = await req('GET', `/api/purchase-orders/${po.id}/workspace`, undefined, cookie);
    assert.equal(poWsAfterGrRes.status, 200);
    const poWsAfterGr = poWsAfterGrRes.json?.workspace ?? poWsAfterGrRes.json;
    assert.equal(poWsAfterGr.purchaseOrder.receiptStatus, 'partially_received');
    assert.equal(poWsAfterGr.purchaseOrder.billingStatus, 'unbilled');
    assert.equal(poWsAfterGr.lines[0].quantityReceived, '4.0000');
    assert.equal(poWsAfterGr.lines[0].quantityOutstanding, '6.0000');

    // Seed supplier bill with a price mismatch (1200 vs PO 1000) to verify authoritative 3-way match detection
    await db.withCompanyDb(activeCompanyId, async (tx) => {
      const bIns = await tx.query<{ id: number }>(
        `INSERT INTO bills (company_id, bill_number, vendor_id, purchase_order_id, bill_date, due_date, status, total, amount_paid, balance_due, currency_code)
         VALUES ($1, 'BILL-3WM-TEST', $2, $3, $4, $4, 'open', 4800, 0, 4800, 'MWK')
         RETURNING id`,
        [activeCompanyId, vendor.id, po.id, today]
      );
      const billId = Number(bIns.rows[0].id);
      await tx.query(
        `INSERT INTO bill_lines (company_id, bill_id, po_line_id, account_id, description, quantity, unit_cost, amount)
         VALUES ($1, $2, $3, $4, 'A4 Bond 80gsm Ream', 4, 1200, 4800)`,
        [activeCompanyId, billId, poLineId, expenseAccount.id]
      );
      await tx.query(
        `UPDATE purchase_order_lines SET billed_qty = 4, billed_amount = 4800 WHERE company_id = $1 AND id = $2`,
        [activeCompanyId, poLineId]
      );
    });

    const poWsMatchRes = await req('GET', `/api/purchase-orders/${po.id}/workspace`, undefined, cookie);
    assert.equal(poWsMatchRes.status, 200);
    const poWsMatch = poWsMatchRes.json?.workspace ?? poWsMatchRes.json;
    assert.equal(poWsMatch.purchaseOrder.receiptStatus, 'partially_received');
    assert.equal(poWsMatch.purchaseOrder.billingStatus, 'partially_billed');
    assert.ok(
      poWsMatch.threeWayMatch.discrepancies.some((d: any) => d.type === 'price_mismatch'),
      'expected 3-way match to detect price_mismatch discrepancy'
    );

    // =========================================================================
    // 5. EXPENSE CLAIM DETAILS WORKSPACE
    // =========================================================================
    const expCreate = await req(
      'POST',
      '/api/expenses/claims',
      {
        claimDate: today,
        category: 'travel',
        description: 'Client delivery fuel voucher',
        amount: '2500',
        expenseAccountId: expenseAccount.id,
        claimantName: 'Admin User',
      },
      cookie
    );
    assert.ok(
      expCreate.status === 200 || expCreate.status === 201,
      `expense create failed: ${expCreate.text}`
    );
    const claim = expCreate.json?.claim ?? expCreate.json?.expenseClaim ?? expCreate.json;

    const expSubmit = await req('POST', `/api/expenses/claims/${claim.id}/submit`, {}, cookie);
    assert.equal(expSubmit.status, 200, `expense submit failed: ${expSubmit.text}`);

    const expSubWsRes = await req('GET', `/api/expenses/claims/${claim.id}/workspace`, undefined, cookie);
    assert.equal(expSubWsRes.status, 200, `expense workspace failed: ${expSubWsRes.text}`);
    const expSubWs = expSubWsRes.json?.workspace ?? expSubWsRes.json;
    assert.equal(expSubWs.expense.approvalStatus, 'pending_approval');
    assert.equal(expSubWs.expense.paymentStatus, 'unpaid');
    assert.equal(expSubWs.controls.makerCheckerBlocked, true, 'creator viewing own claim must flag makerCheckerBlocked');

    const expApprove = await req('POST', `/api/expenses/claims/${claim.id}/approve`, {}, cookie);
    if (expApprove.status === 200) {
      const expReimb = await req(
        'POST',
        `/api/expenses/claims/${claim.id}/reimburse`,
        { bankAccountId: bankAccount.id, method: 'bank_transfer', reference: 'REIMB-WS-1' },
        cookie
      );
      assert.equal(expReimb.status, 200, `expense reimburse failed: ${expReimb.text}`);

      const expDoneWsRes = await req('GET', `/api/expenses/claims/${claim.id}/workspace`, undefined, cookie);
      assert.equal(expDoneWsRes.status, 200);
      const expDoneWs = expDoneWsRes.json?.workspace ?? expDoneWsRes.json;
      assert.equal(expDoneWs.expense.status, 'reimbursed');
      assert.equal(expDoneWs.expense.paymentStatus, 'paid');
      assert.equal(expDoneWs.expense.immutable, true);
      assert.equal(expDoneWs.totals.amountPaid, '2500.0000');
      assert.equal(expDoneWs.totals.outstandingAmount, '0.0000');
      assert.equal(expDoneWs.journal?.isBalanced, true);
    }

    // =========================================================================
    // 6. CROSS-TENANT 404 ISOLATION CHECKS
    // =========================================================================
    const otherCompanyId = activeCompanyId + 9999;
    await db.withCompanyDb(otherCompanyId, async (tx) => {
      await assert.rejects(() => getReceiptWorkspace(tx, otherCompanyId, pmt.id), (e: any) => (e?.statusCode ?? e?.status) === 404);
      await assert.rejects(() => getSalesOrderWorkspace(tx, otherCompanyId, soId!), (e: any) => (e?.statusCode ?? e?.status) === 404);
      await assert.rejects(() => getPurchaseOrderWorkspace(tx, otherCompanyId, po.id), (e: any) => (e?.statusCode ?? e?.status) === 404);
      await assert.rejects(() => getExpenseClaimWorkspace(tx, otherCompanyId, claim.id), (e: any) => (e?.statusCode ?? e?.status) === 404);
    });

    console.log('ALL DOCUMENT WORKSPACE INTEGRATION TESTS PASSED');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('DOCUMENT WORKSPACE TEST FAILED:', err);
  process.exit(1);
});
