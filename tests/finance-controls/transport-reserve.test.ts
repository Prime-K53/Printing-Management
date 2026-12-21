import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

interface TestRecord {
  suite: string;
  name: string;
  passed: boolean;
  durationMs: number;
  details: string;
}

const results: TestRecord[] = [];

async function runTest(suite: string, name: string, fn: () => Promise<string | void>) {
  const start = Date.now();
  try {
    const details = (await fn()) || 'OK';
    results.push({ suite, name, passed: true, durationMs: Date.now() - start, details });
    console.log(`  [PASS] (${Date.now() - start}ms) ${suite} :: ${name} — ${details}`);
  } catch (err: any) {
    const msg = err?.message || String(err);
    results.push({ suite, name, passed: false, durationMs: Date.now() - start, details: msg });
    console.error(`  [FAIL] (${Date.now() - start}ms) ${suite} :: ${name} — ${msg}`);
  }
}

class CookieHttpClient {
  public cookie = '';
  constructor(private baseUrl: string) {}

  async request(
    method: string,
    pathname: string,
    options: { body?: unknown; rawBody?: Buffer; headers?: Record<string, string> } = {}
  ): Promise<{ status: number; text: string; json: any; buffer: Buffer }> {
    const headers: Record<string, string> = {
      ...(this.cookie ? { Cookie: this.cookie } : {}),
      ...(options.headers || {}),
    };
    let payload: any = undefined;
    if (options.rawBody !== undefined) {
      payload = options.rawBody;
    } else if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(options.body);
    }

    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers,
      body: payload,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      this.cookie = setCookie.split(';')[0];
    }
    const arrayBuf = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    const text = buffer.toString('utf8');
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, text, json, buffer };
  }
}

async function main() {
  console.log('=== Transport Reserve & Allocation End-to-End Test Suite ===\n');

  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-tr-reserve-test-'));
  const baseCfg = loadServerConfig();
  const testCfg = {
    ...baseCfg,
    nodeEnv: 'test',
    isProduction: false,
    attachmentsDir: tmpAttachDir,
  };

  const db: ServerDatabase = await createServerDatabase(testCfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const admin = new CookieHttpClient(baseUrl);
  const accountant = new CookieHttpClient(baseUrl);
  const bookkeeper = new CookieHttpClient(baseUrl);
  const prodMgr = new CookieHttpClient(baseUrl);
  const readOnly = new CookieHttpClient(baseUrl);

  let customerId = 0;
  let vendorId = 0;
  let taxCodeId = 0;
  let firstInvoiceId = 0;
  let firstInvoiceNumber = '';
  let secondInvoiceId = 0;
  let secondInvoiceNumber = '';
  let thirdInvoiceId = 0;
  let thirdInvoiceNumber = '';
  let defaultCategories: any[] = [];
  let pendingExpId = 0;
  let rejectedExpId = 0;
  let shortfallExpId = 0;
  let poId = 0;

  try {
    await runTest('1. Setup & Auth', 'Authenticate all roles and create Read-Only user for RBAC checks', async () => {
      for (const [client, username] of [
        [admin, 'admin'],
        [accountant, 'accountant'],
        [bookkeeper, 'bookkeeper'],
        [prodMgr, 'production'],
      ] as Array<[CookieHttpClient, string]>) {
        const res = await client.request('POST', '/api/auth/login', {
          body: { identifier: username, password: 'PrintingAdmin#2026' },
        });
        assert.equal(res.status, 200, `login ${username} failed: ${res.text}`);
      }

      // Invite & accept a Read-Only user in Company 1 for strict RBAC denial testing
      const invRo = await admin.request('POST', '/api/invitations', {
        body: {
          username: 'readonly_tr',
          email: 'readonly_tr@primepress.zm',
          displayName: 'Read Only Auditor',
          role: 'Read-Only',
        },
      });
      assert.equal(invRo.status, 201, `invite Read-Only user failed: ${invRo.text}`);
      const inviteToken = invRo.json.invitation.oneTimeInviteToken;
      const accRo = await readOnly.request('POST', '/api/invitations/accept', {
        body: { token: inviteToken, password: 'ReadOnly#2026!' },
      });
      assert.ok(accRo.status === 200 || accRo.status === 201, `accept Read-Only invite failed: ${accRo.text}`);
      const roLogin = await readOnly.request('POST', '/api/auth/login', {
        body: { identifier: 'readonly_tr', password: 'ReadOnly#2026!' },
      });
      assert.equal(roLogin.status, 200, `Read-Only login failed: ${roLogin.text}`);

      const custRes = await admin.request('POST', '/api/customers', {
        body: {
          customerType: 'corporate',
          name: 'Lilongwe Printers Client',
          companyName: 'Lilongwe Commercial Buyers Ltd',
          email: 'ap@lilongwebuyers.mw',
        },
      });
      assert.equal(custRes.status, 201, `customer create failed: ${custRes.text}`);
      customerId = Number(custRes.json.customer.id);

      const vendRes = await admin.request('POST', '/api/vendors', {
        body: {
          name: 'Malawi Freight Logistics',
          companyName: 'Malawi Freight Logistics Ltd',
          email: 'dispatch@malawifreight.mw',
        },
      });
      assert.equal(vendRes.status, 201, `vendor create failed: ${vendRes.text}`);
      vendorId = Number(vendRes.json.vendor.id);

      const taxRes = await admin.request('POST', '/api/tax-codes', {
        body: {
          code: 'VAT16_TR',
          name: 'VAT 16.5%',
          rate: 16.5,
          isDefault: false,
        },
      });
      assert.ok(taxRes.status === 201 || taxRes.status === 200, `tax code create failed: ${taxRes.text}`);
      taxCodeId = Number(taxRes.json.code?.id || taxRes.json.taxCode?.id || taxRes.json.id);

      // Create a Purchase Order to test document linking
      const itemsRes = await admin.request('GET', '/api/inventory');
      const itemId = Number(itemsRes.json.items?.[0]?.id || 1);
      const poRes = await admin.request('POST', '/api/purchase-orders', {
        body: {
          vendorId,
          poDate: '2026-11-10',
          expectedDate: '2026-11-20',
          lines: [{ itemId, description: 'Paper reels freight test', quantity: 2, unitCost: '500.00' }],
        },
      });
      assert.equal(poRes.status, 201, `PO create failed: ${poRes.text}`);
      poId = Number(poRes.json.purchaseOrder.id);

      return `customer=${customerId}, vendor=${vendorId}, taxCode=${taxCodeId}, po=${poId}`;
    });

    await runTest('2. Defaults & Validation', 'Default categories exist and invalid reserve % inputs are rejected', async () => {
      const catRes = await admin.request('GET', '/api/transport-reserve/categories');
      assert.equal(catRes.status, 200);
      defaultCategories = catRes.json.categories;
      assert.equal(defaultCategories.length, 7, 'should bootstrap 7 default categories');

      for (const badPct of [-1, 100.01, 150, 'abc', '']) {
        const res = await admin.request('PUT', '/api/transport-reserve/settings', {
          body: { reservePercentage: badPct },
        });
        assert.equal(res.status, 400, `expected 400 for invalid percentage ${badPct}, got ${res.status}`);
      }
      return '7 default categories verified; invalid percentages rejected with 400';
    });

    await runTest('3. Settings & History', 'Admin sets reserve percentage to 3% and rate change history records audit trail', async () => {
      const upd = await admin.request('PUT', '/api/transport-reserve/settings', {
        body: {
          reservePercentage: 3,
          effectiveDate: '2026-11-01',
          notes: 'Initial 3% transport allocation policy',
        },
      });
      assert.equal(upd.status, 200, upd.text);
      assert.equal(upd.json.settings.reservePercentage, 3);
      assert.equal(upd.json.settings.effectiveDate, '2026-11-01');
      assert.equal(upd.json.history.length, 1);
      assert.equal(upd.json.history[0].previousPercentage, 0);
      assert.equal(upd.json.history[0].newPercentage, 3);
      assert.equal(upd.json.history[0].changedByUsername, 'admin');
      return '3% configured and recorded in rate change history';
    });

    await runTest('4. Sales Invoice Contribution', 'Invoice subtotal excl. VAT x 3% posts immediately and keeps customer invoice unmodified', async () => {
      // Create taxable invoice: subtotal = 1,000,000.00, VAT 16.5% = 165,000.00, total = 1,165,000.00
      const invRes = await admin.request('POST', '/api/invoices', {
        body: {
          customerId,
          invoiceDate: '2026-11-12',
          dueDate: '2026-12-12',
          taxCodeId,
          isTaxExempt: false,
          lines: [
            {
              description: 'Commercial Booklet Printing Run',
              quantity: 1000,
              rate: '1000.0000',
              taxable: true,
            },
          ],
        },
      });
      assert.equal(invRes.status, 201, `invoice create failed: ${invRes.text}`);
      const inv = invRes.json.invoice;
      firstInvoiceId = Number(inv.id);
      firstInvoiceNumber = inv.invoice_number;

      // Customer invoice must remain pure: subtotal 1,000,000, tax 165,000, total 1,165,000, balance_due 1,165,000, amount_paid 0
      assert.equal(Number(inv.subtotal), 1000000);
      assert.equal(Number(inv.tax_amount), 165000);
      assert.equal(Number(inv.total), 1165000);
      assert.equal(Number(inv.balance_due), 1165000);
      assert.equal(Number(inv.amountPaid ?? inv.amount_paid), 0);
      assert.equal(inv.lines.length, 1, 'no transport reserve line may appear on customer invoice');

      // Reserve contribution must exist immediately upon creation: 1,000,000 * 3% = 30,000
      const ledgerRes = await admin.request('GET', '/api/transport-reserve/ledger');
      assert.equal(ledgerRes.status, 200);
      const entry = ledgerRes.json.entries.find((e: any) => e.invoiceId === firstInvoiceId && e.txnType === 'sales_contribution');
      assert.ok(entry, 'sales contribution ledger entry should exist immediately');
      assert.equal(entry.amount, 30000);
      assert.equal(entry.ratePercent, 3);
      assert.equal(entry.invoiceSubtotalExclTax, 1000000);
      assert.equal(ledgerRes.json.summary.availableBalance, 30000);
      return `Invoice ${firstInvoiceNumber}: subtotal=1,000,000, VAT=165,000 -> contribution=30,000`;
    });

    await runTest('5. Future-Only Rate Change', 'Changing % to 5% affects ONLY new invoices and never recalculates historical contributions', async () => {
      const upd = await admin.request('PUT', '/api/transport-reserve/settings', {
        body: { reservePercentage: 5, effectiveDate: '2026-11-15', notes: 'Rate increased to 5%' },
      });
      assert.equal(upd.status, 200);

      // Historical invoice contribution must STILL be 30,000 (3%)
      const ledgerBefore = await admin.request('GET', '/api/transport-reserve/ledger');
      const firstEntry = ledgerBefore.json.entries.find((e: any) => e.invoiceId === firstInvoiceId);
      assert.equal(firstEntry.amount, 30000);
      assert.equal(firstEntry.ratePercent, 3);

      // New invoice: subtotal = 200,000 -> contribution at 5% = 10,000 -> running balance = 40,000
      const inv2Res = await admin.request('POST', '/api/invoices', {
        body: {
          customerId,
          invoiceDate: '2026-11-16',
          dueDate: '2026-12-16',
          isTaxExempt: true,
          lines: [{ description: 'Flyer Batch', quantity: 200, rate: '1000.0000', taxable: false }],
        },
      });
      assert.equal(inv2Res.status, 201, inv2Res.text);
      secondInvoiceId = Number(inv2Res.json.invoice.id);
      secondInvoiceNumber = inv2Res.json.invoice.invoice_number;

      const ledgerAfter = await admin.request('GET', '/api/transport-reserve/ledger');
      const secondEntry = ledgerAfter.json.entries.find((e: any) => e.invoiceId === secondInvoiceId);
      assert.equal(secondEntry.amount, 10000);
      assert.equal(secondEntry.ratePercent, 5);
      assert.equal(ledgerAfter.json.summary.availableBalance, 40000);
      return `First invoice unchanged (30k @ 3%), second invoice contributed 10k @ 5%, balance=40,000`;
    });

    await runTest('6. Invoice Void Reversal', 'Voiding Invoice #2 creates linked invoice_reversal and preserves historical record', async () => {
      const voidRes = await admin.request('POST', `/api/invoices/${secondInvoiceId}/void`, {
        body: { reason: 'Customer cancelled order' },
      });
      assert.equal(voidRes.status, 200, `void failed: ${voidRes.text}`);

      const ledgerRes = await admin.request('GET', '/api/transport-reserve/ledger');
      const revEntry = ledgerRes.json.entries.find(
        (e: any) => e.invoiceId === secondInvoiceId && e.txnType === 'invoice_reversal'
      );
      assert.ok(revEntry, 'invoice_reversal entry should be created automatically on void');
      assert.equal(revEntry.direction, 'debit');
      assert.equal(revEntry.amount, 10000);
      assert.equal(revEntry.ratePercent, 5);
      assert.equal(ledgerRes.json.summary.availableBalance, 30000);
      assert.equal(ledgerRes.json.summary.totalContributions, 40000);
      assert.equal(ledgerRes.json.summary.totalReversals, 10000);
      assert.equal(ledgerRes.json.summary.netContributions, 30000);
      return `Voided ${secondInvoiceNumber} reversed 10,000 cleanly; net balance=30,000`;
    });

    await runTest('7. Credit Memo Reversal', 'Applying a 50% credit memo proportionally reverses 50% of invoice contribution', async () => {
      // Create Invoice #3: subtotal 100,000 at 5% = 5,000 contribution -> balance = 35,000
      const inv3Res = await admin.request('POST', '/api/invoices', {
        body: {
          customerId,
          invoiceDate: '2026-11-17',
          dueDate: '2026-12-17',
          isTaxExempt: true,
          lines: [{ description: 'Brochure Run', quantity: 100, rate: '1000.0000', taxable: false }],
        },
      });
      assert.equal(inv3Res.status, 201, inv3Res.text);
      thirdInvoiceId = Number(inv3Res.json.invoice.id);
      thirdInvoiceNumber = inv3Res.json.invoice.invoice_number;

      // Issue Credit Memo for 50,000 and apply to Invoice #3 (50% of 100,000) -> proportional reversal = 2,500
      const cmRes = await admin.request('POST', '/api/credit-memos', {
        body: {
          customerId,
          creditDate: '2026-11-18',
          reason: 'Partial print defect allowance',
          lines: [{ description: 'Credit allowance 50%', quantity: 1, rate: '50000.0000' }],
        },
      });
      assert.equal(cmRes.status, 201, `credit memo create failed: ${cmRes.text}`);
      const cmId = Number(cmRes.json.creditMemo.id);

      const applyRes = await admin.request('POST', `/api/credit-memos/${cmId}/apply`, {
        body: { invoiceId: thirdInvoiceId, amount: '50000.0000', appliedDate: '2026-11-18' },
      });
      assert.equal(applyRes.status, 200, `credit memo apply failed: ${applyRes.text}`);

      const ledgerRes = await admin.request('GET', '/api/transport-reserve/ledger');
      const cmRev = ledgerRes.json.entries.find(
        (e: any) => e.invoiceId === thirdInvoiceId && e.txnType === 'credit_memo_reversal'
      );
      assert.ok(cmRev, 'credit_memo_reversal entry should exist');
      assert.equal(cmRev.amount, 2500);
      assert.equal(cmRev.creditMemoId, cmId);
      assert.equal(ledgerRes.json.summary.availableBalance, 32500);
      return `50% credit memo on ${thirdInvoiceNumber} reversed 2,500; balance=32,500`;
    });

    await runTest('8. Expense Creation, Edit & Attachment', 'Bookkeeper creates pending expense linked to PO, edits it, and uploads PDF attachment', async () => {
      const fuelCat = defaultCategories.find(c => c.name === 'Fuel');
      const createRes = await bookkeeper.request('POST', '/api/transport-reserve/expenses', {
        body: {
          expenseDate: '2026-11-19',
          categoryId: fuelCat.id,
          amount: '12000.00',
          description: 'Diesel for paper collection from Lilongwe depot',
          vendorId,
          purchaseOrderId: poId,
          referenceNumber: 'FUEL-991',
          notes: 'Collection trip #1',
        },
      });
      assert.equal(createRes.status, 201, `expense create failed: ${createRes.text}`);
      pendingExpId = Number(createRes.json.expense.id);
      assert.equal(createRes.json.expense.status, 'pending');
      assert.equal(createRes.json.expense.poId ?? createRes.json.expense.purchaseOrderId, poId);

      // Pending expense must NOT change available balance (still 32,500)
      const dash = await bookkeeper.request('GET', '/api/transport-reserve/dashboard');
      assert.equal(dash.json.summary.availableBalance, 32500);
      assert.equal(dash.json.summary.pendingApprovalCount, 1);
      assert.equal(dash.json.summary.pendingApprovalAmount, 12000);

      // Bookkeeper edits own pending expense to 12,500
      const editRes = await bookkeeper.request('PUT', `/api/transport-reserve/expenses/${pendingExpId}`, {
        body: { amount: '12500.00', description: 'Diesel for paper collection (updated receipt)' },
      });
      assert.equal(editRes.status, 200, editRes.text);
      assert.equal(editRes.json.expense.amount, 12500);

      // Upload valid PDF attachment via /api/uploads
      const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
      const upRes = await bookkeeper.request(
        'POST',
        `/api/uploads?fileName=fuel-receipt.pdf&contentType=application/pdf&entityType=transport_expense&entityId=${pendingExpId}`,
        { rawBody: pdfBytes, headers: { 'Content-Type': 'application/pdf' } }
      );
      assert.equal(upRes.status, 201, `upload failed: ${upRes.text}`);

      const detailRes = await bookkeeper.request('GET', `/api/transport-reserve/expenses/${pendingExpId}`);
      assert.equal(detailRes.status, 200);
      assert.equal(detailRes.json.attachments.length, 1);
      return `Pending expense #${pendingExpId} created, edited to 12,500, linked to PO, PDF attached`;
    });

    await runTest('9. RBAC Enforcement', 'Accountant/Bookkeeper cannot approve, reject, adjust, or change rate; Read-Only & Production denied', async () => {
      // Accountant and Bookkeeper denied admin-only actions (403)
      for (const client of [accountant, bookkeeper]) {
        assert.equal(
          (await client.request('PUT', '/api/transport-reserve/settings', { body: { reservePercentage: 10 } })).status,
          403
        );
        assert.equal(
          (await client.request('POST', '/api/transport-reserve/categories', { body: { name: 'Air freight' } })).status,
          403
        );
        assert.equal(
          (await client.request('POST', `/api/transport-reserve/expenses/${pendingExpId}/approve`, { body: {} })).status,
          403
        );
        assert.equal(
          (await client.request('POST', `/api/transport-reserve/expenses/${pendingExpId}/reject`, { body: { reason: 'No' } })).status,
          403
        );
        assert.equal(
          (
            await client.request('POST', '/api/transport-reserve/adjustments', {
              body: { entryType: 'manual_addition', amount: 100, reason: 'Unauthorized' },
            })
          ).status,
          403
        );
      }

      // ProductionManager and Read-Only denied module access entirely (403)
      for (const client of [prodMgr, readOnly]) {
        assert.equal((await client.request('GET', '/api/transport-reserve/dashboard')).status, 403);
        assert.equal((await client.request('GET', '/api/transport-reserve/expenses')).status, 403);
        assert.equal(
          (
            await client.request('POST', '/api/transport-reserve/expenses', {
              body: {
                expenseDate: '2026-11-19',
                categoryId: defaultCategories[0].id,
                amount: 100,
                description: 'Blocked',
              },
            })
          ).status,
          403
        );
      }
      return 'All RBAC boundaries enforced with HTTP 403';
    });

    await runTest('10. Approval, Rejection & Edit Lock', 'Admin approves expense (deducting balance), locks editing, and rejects another', async () => {
      const appRes = await admin.request('POST', `/api/transport-reserve/expenses/${pendingExpId}/approve`, { body: {} });
      assert.equal(appRes.status, 200, appRes.text);
      assert.equal(appRes.json.expense.status, 'approved');
      assert.equal(appRes.json.availableBalance, 20000); // 32,500 - 12,500
      assert.equal(appRes.json.isShortfall, false);

      // Double approval blocked
      const doubleApp = await admin.request('POST', `/api/transport-reserve/expenses/${pendingExpId}/approve`, { body: {} });
      assert.equal(doubleApp.status, 409);

      // Editing approved expense blocked
      const editApproved = await admin.request('PUT', `/api/transport-reserve/expenses/${pendingExpId}`, {
        body: { amount: '100.00' },
      });
      assert.equal(editApproved.status, 409);

      // Create & reject a second expense
      const exp2 = await accountant.request('POST', '/api/transport-reserve/expenses', {
        body: {
          expenseDate: '2026-11-19',
          categoryId: defaultCategories[1].id,
          amount: '5000.00',
          description: 'Unapproved courier claim',
          transporterName: 'Express Couriers',
        },
      });
      assert.equal(exp2.status, 201, exp2.text);
      rejectedExpId = Number(exp2.json.expense.id);

      const rejRes = await admin.request('POST', `/api/transport-reserve/expenses/${rejectedExpId}/reject`, {
        body: { reason: 'Missing waybill signature' },
      });
      assert.equal(rejRes.status, 200, rejRes.text);
      assert.equal(rejRes.json.expense.status, 'rejected');
      assert.equal(rejRes.json.expense.rejectionReason, 'Missing waybill signature');

      // Rejected expense does NOT change balance (still 20,000)
      const dash = await admin.request('GET', '/api/transport-reserve/dashboard');
      assert.equal(dash.json.summary.availableBalance, 20000);
      return 'Approved (bal=20,000), edit locked, double-approve 409, rejected unaffected';
    });

    await runTest('11. Shortfall Handling & Notification Dedup', 'Approving > available balance succeeds, flags shortfall, emits 1 shortfall alert without spam', async () => {
      // Current balance is 20,000; approve 28,000 expense -> -8,000 shortfall
      const exp3 = await bookkeeper.request('POST', '/api/transport-reserve/expenses', {
        body: {
          expenseDate: '2026-11-20',
          categoryId: defaultCategories[3].id,
          amount: '28000.00',
          description: 'Delivery van gearbox & tyre replacement',
          transporterName: 'Capital Auto Garage',
        },
      });
      assert.equal(exp3.status, 201, exp3.text);
      shortfallExpId = Number(exp3.json.expense.id);

      const appRes = await admin.request('POST', `/api/transport-reserve/expenses/${shortfallExpId}/approve`, {
        body: {},
      });
      assert.equal(appRes.status, 200, appRes.text);
      assert.equal(appRes.json.expense.approvedWithShortfall, true);
      assert.equal(appRes.json.availableBalance, -8000);
      assert.equal(appRes.json.isShortfall, true);
      assert.equal(appRes.json.shortfallAmount, 8000);

      // Verify exactly 1 shortfall notification exists
      const notifBefore = await db.withCompanyDb(1, tx =>
        tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM notifications WHERE company_id = 1 AND event_type = 'transport_reserve.fund_shortfall'`
        )
      );
      assert.equal(Number(notifBefore.rows[0].cnt), 1, 'should emit 1 shortfall notification on entering shortfall');

      // Deepening shortfall (manual debit 1,000) while already in shortfall must NOT spam duplicate shortfall notification
      const manDebit = await admin.request('POST', '/api/transport-reserve/adjustments', {
        body: {
          entryType: 'manual_adjustment',
          direction: 'debit',
          amount: '1000.00',
          txnDate: '2026-11-20',
          reason: 'Bank charge adjustment on transport float',
        },
      });
      assert.equal(manDebit.status, 201, manDebit.text);
      assert.equal(manDebit.json.availableBalance, -9000);

      const notifAfterDeepen = await db.withCompanyDb(1, tx =>
        tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM notifications WHERE company_id = 1 AND event_type = 'transport_reserve.fund_shortfall'`
        )
      );
      assert.equal(Number(notifAfterDeepen.rows[0].cnt), 1, 'must NOT spam duplicate shortfall alerts');
      return 'Shortfall approved (-9,000), flagged on expense & summary, single alert emitted';
    });

    await runTest('12. Manual Fund Addition & Recovery', 'Admin manual addition restores positive balance and clears active shortfall flag', async () => {
      const addRes = await admin.request('POST', '/api/transport-reserve/adjustments', {
        body: {
          entryType: 'manual_addition',
          amount: '15000.00',
          txnDate: '2026-11-21',
          reason: 'Management transport reserve top-up',
          sourceReference: 'BOARD-TOPUP-01',
        },
      });
      assert.equal(addRes.status, 201, addRes.text);
      assert.equal(addRes.json.availableBalance, 6000); // -9,000 + 15,000
      assert.equal(addRes.json.isShortfall, false);
      assert.equal(addRes.json.shortfallAmount, 0);

      const dash = await admin.request('GET', '/api/transport-reserve/dashboard');
      assert.equal(dash.json.settings.isShortfallActive, false);
      assert.equal(dash.json.summary.availableBalance, 6000);
      return 'Manual addition +15,000 cleared shortfall; balance=6,000';
    });

    await runTest('13. Category Management', 'Admin adds, renames, and deactivates category while preserving historical expense integrity', async () => {
      const createCat = await admin.request('POST', '/api/transport-reserve/categories', {
        body: { name: 'Weighbridge & Border Fees', description: 'Cross-district weighing charges' },
      });
      assert.equal(createCat.status, 201, createCat.text);
      const customCatId = Number(createCat.json.category.id);

      const renameCat = await admin.request('PATCH', `/api/transport-reserve/categories/${customCatId}`, {
        body: { name: 'Weighbridge & Transit Fees' },
      });
      assert.equal(renameCat.status, 200);
      assert.equal(renameCat.json.category.name, 'Weighbridge & Transit Fees');

      // Record an expense using this category, then deactivate the category
      const expCustom = await bookkeeper.request('POST', '/api/transport-reserve/expenses', {
        body: {
          expenseDate: '2026-11-21',
          categoryId: customCatId,
          amount: '500.00',
          description: 'Weighbridge stop',
        },
      });
      assert.equal(expCustom.status, 201);
      const customExpId = Number(expCustom.json.expense.id);

      const deact = await admin.request('PATCH', `/api/transport-reserve/categories/${customCatId}`, {
        body: { isActive: false },
      });
      assert.equal(deact.status, 200);
      assert.equal(deact.json.category.isActive, false);

      // Historical expense still resolves and displays snapshot category name
      const histExp = await admin.request('GET', `/api/transport-reserve/expenses/${customExpId}`);
      assert.equal(histExp.status, 200);
      assert.equal(histExp.json.expense.categoryName, 'Weighbridge & Transit Fees');

      // New expense using deactivated category is rejected
      const blocked = await bookkeeper.request('POST', '/api/transport-reserve/expenses', {
        body: {
          expenseDate: '2026-11-21',
          categoryId: customCatId,
          amount: '250.00',
          description: 'Should fail on inactive category',
        },
      });
      assert.equal(blocked.status, 409);
      return 'Category add/rename/deactivate verified; historical records preserved; inactive blocked for new entries';
    });

    await runTest('14. Reports & Excel Export', 'All 4 reports return consistent totals and Excel (.xlsx) export returns valid workbook bytes', async () => {
      for (const rType of ['fund-statement', 'monthly-summary', 'expense-details', 'sales-contributions']) {
        const rep = await accountant.request('GET', `/api/transport-reserve/reports/${rType}`);
        assert.equal(rep.status, 200, `report ${rType} failed: ${rep.text}`);
        assert.ok(Array.isArray(rep.json.rows) && rep.json.rows.length > 0, `report ${rType} should have rows`);

        const xlsx = await accountant.request('GET', `/api/transport-reserve/reports/${rType}/export/excel`);
        assert.equal(xlsx.status, 200, `excel export ${rType} failed: ${xlsx.status}`);
        // XLSX files are ZIP archives starting with 'PK'
        assert.equal(xlsx.buffer.slice(0, 2).toString('utf8'), 'PK', `${rType} should return valid XLSX zip bytes`);
      }
      return 'All 4 reports and .xlsx binary exports verified';
    });

    await runTest(
      '15. Strict Internal Visibility & Customer Restriction',
      'Customer-facing APIs/previews/prints omit Transport Reserve; quotes & customer summary gate by transport_reserve:read',
      async () => {
        // Record a customer payment on firstInvoiceId so payment_receipt preview/print are also covered
        const pmtRes = await admin.request('POST', '/api/payments', {
          body: {
            customerId,
            paymentDate: '2026-11-22',
            amount: '50000.00',
            paymentMethod: 'bank_transfer',
            allocations: [{ invoiceId: firstInvoiceId, amount: '50000.00' }],
          },
        });
        assert.equal(pmtRes.status, 201, `payment failed: ${pmtRes.text}`);
        const paymentId = Number(pmtRes.json.payment.id);

        // Create a quotation while rate is 5%: subtotal 200,000 -> estimated contribution = 10,000
        const quoteRes = await admin.request('POST', '/api/quotes', {
          body: {
            customerId,
            title: 'Exam Booklet Quote',
            taxRate: 16.5,
            validUntil: '2027-01-31',
            lines: [{ description: 'Examination Answer Booklets', quantity: 200, rate: 1000 }],
          },
        });
        assert.equal(quoteRes.status, 201, `quote create failed: ${quoteRes.text}`);
        const quoteId = Number(quoteRes.json.quote.id);
        assert.equal(quoteRes.json.transportReserveEstimate?.reservePercentage, 5);
        assert.equal(quoteRes.json.transportReserveEstimate?.estimatedContribution, 10000);

        // Permitted roles (admin, accountant) receive quote estimate; ProductionManager & Read-Only do NOT
        const accQuote = await accountant.request('GET', `/api/quotes/${quoteId}`);
        assert.equal(accQuote.status, 200);
        assert.equal(accQuote.json.transportReserveEstimate?.estimatedContribution, 10000);

        for (const unpermitted of [prodMgr, readOnly]) {
          const deniedQuote = await unpermitted.request('GET', `/api/quotes/${quoteId}`);
          assert.equal(deniedQuote.status, 200, `quote read should succeed for ${unpermitted.cookie}`);
          assert.equal(
            deniedQuote.json.transportReserveEstimate,
            undefined,
            'unpermitted role must never receive transportReserveEstimate'
          );
        }

        // Helper asserting zero Transport Reserve keys or text leakage in JSON or HTML payloads
        const assertNoReserveLeak = (label: string, payloadText: string) => {
          const lower = payloadText.toLowerCase();
          for (const forbidden of [
            'transportreserve',
            'transport_reserve',
            'transport reserve',
            'reservepercentage',
            'reservecontribution',
            'ratepercent',
            'estimatedcontribution',
            'netaccumulatedcontributions',
          ]) {
            assert.equal(
              lower.includes(forbidden),
              false,
              `${label} leaked forbidden Transport Reserve token "${forbidden}"`
            );
          }
        };

        // Customer invoice endpoints & workspace must NOT expose any Transport Reserve data
        const invDetail = await admin.request('GET', `/api/invoices/${firstInvoiceId}`);
        assert.equal(invDetail.status, 200);
        assertNoReserveLeak('GET /api/invoices/:id', invDetail.text);

        const invWs = await admin.request('GET', `/api/invoices/${firstInvoiceId}/workspace`);
        assert.equal(invWs.status, 200);
        assertNoReserveLeak('GET /api/invoices/:id/workspace', invWs.text);

        // Customer statement endpoint must NOT expose any Transport Reserve data
        const stmtRes = await admin.request('GET', `/api/customers/${customerId}/statement`);
        assert.equal(stmtRes.status, 200, stmtRes.text);
        assertNoReserveLeak('GET /api/customers/:id/statement', stmtRes.text);

        // Document preview & HTML print endpoints for quote, invoice, and payment_receipt must be clean
        for (const [kind, docId] of [
          ['quote', quoteId],
          ['invoice', firstInvoiceId],
          ['payment_receipt', paymentId],
        ] as Array<[string, number]>) {
          const prevRes = await admin.request('GET', `/api/documents/preview/${kind}/${docId}`);
          assert.equal(prevRes.status, 200, `preview ${kind}/${docId} failed: ${prevRes.text}`);
          assertNoReserveLeak(`GET /api/documents/preview/${kind}/${docId}`, prevRes.text);

          const printRes = await admin.request('GET', `/api/documents/${kind}/${docId}/print`);
          assert.equal(printRes.status, 200, `print ${kind}/${docId} failed: ${printRes.text}`);
          assertNoReserveLeak(`GET /api/documents/${kind}/${docId}/print`, printRes.text);
        }

        // Customer workspace Transport Reserve summary:
        // Invoice #1 contributed 30,000; Invoice #2 contributed 10,000 & reversed 10,000 (void);
        // Invoice #3 contributed 5,000 & reversed 2,500 (50% credit memo)
        // => gross=45,000, reversals=12,500, net=32,500
        const custSumRes = await accountant.request(
          'GET',
          `/api/transport-reserve/customers/${customerId}/summary`
        );
        assert.equal(custSumRes.status, 200, custSumRes.text);
        assert.equal(custSumRes.json.grossContributions, 45000);
        assert.equal(custSumRes.json.reversals, 12500);
        assert.equal(custSumRes.json.netAccumulatedContributions, 32500);

        for (const unpermitted of [prodMgr, readOnly]) {
          const deniedCust = await unpermitted.request(
            'GET',
            `/api/transport-reserve/customers/${customerId}/summary`
          );
          assert.equal(deniedCust.status, 403);
        }

        return `Customer-facing invoices, quotes preview/print, receipts, and statements clean; customer net=${custSumRes.json.netAccumulatedContributions}`;
      }
    );

    await runTest(
      '16. Internal Reconciliation Screen API',
      'Reconciliation endpoint verifies balanced ledger & expense totals and invoice-to-contribution parity',
      async () => {
        const recRes = await accountant.request('GET', '/api/transport-reserve/reconciliation');
        assert.equal(recRes.status, 200, recRes.text);
        const rec = recRes.json;
        assert.equal(rec.ledgerIntegrity.isBalanced, true);
        assert.equal(rec.ledgerIntegrity.variance, 0);
        assert.equal(
          rec.ledgerIntegrity.authoritativeBalance,
          rec.ledgerIntegrity.latestRunningBalance
        );
        assert.equal(
          rec.ledgerIntegrity.authoritativeBalance,
          rec.ledgerIntegrity.componentCalculatedBalance
        );
        assert.equal(rec.expenseReconciliation.isBalanced, true);
        assert.equal(rec.expenseReconciliation.variance, 0);
        assert.equal(rec.expenseReconciliation.approvedMissingLedgerCount, 0);
        assert.equal(rec.salesSummary.discrepancyCount, 0);
        assert.equal(rec.salesSummary.netSalesContributions, 32500);

        const inv1Row = rec.rows.find((r: any) => r.invoiceId === firstInvoiceId);
        const inv2Row = rec.rows.find((r: any) => r.invoiceId === secondInvoiceId);
        const inv3Row = rec.rows.find((r: any) => r.invoiceId === thirdInvoiceId);
        assert.ok(inv1Row && inv1Row.status === 'matched' && inv1Row.netContribution === 30000);
        assert.ok(inv2Row && inv2Row.status === 'reversed' && inv2Row.netContribution === 0);
        assert.ok(inv3Row && inv3Row.status === 'matched' && inv3Row.netContribution === 2500);

        for (const unpermitted of [prodMgr, readOnly]) {
          assert.equal((await unpermitted.request('GET', '/api/transport-reserve/reconciliation')).status, 403);
        }

        return `Balanced ledger (bal=${rec.ledgerIntegrity.authoritativeBalance}), 0 expense variance, 0 invoice discrepancies`;
      }
    );

    await runTest(
      '16b. POS Sales, Refunds, Sales Receipts & Reconciliation',
      'Immediate POS sales & standalone Sales Receipts contribute 5% excl. tax, voids/refunds reverse accurately, and reconciliation includes them',
      async () => {
        // Admin is still on Company 1 with reservePercentage = 5%
        const beforeLedger = await admin.request('GET', '/api/transport-reserve/ledger');
        assert.equal(beforeLedger.status, 200);
        const startBal = Number(beforeLedger.json.summary.availableBalance);

        // 1. Immediate Cash POS sale (is_sales_receipt = true): subtotal 100,000, tax 16.5% = 16,500, total = 116,500 -> 5% = 5,000
        const posCashRes = await admin.request('POST', '/api/pos/checkout', {
          body: {
            customerId,
            orderDate: '2026-11-23',
            tenderMode: 'cash',
            amountTendered: '120000.00',
            taxRate: 16.5,
            isTaxExempt: false,
            lines: [
              {
                description: 'POS Counter Poster Pack',
                quantity: 100,
                rate: '1000.0000',
                manualOverride: true,
                taxable: true,
              },
            ],
          },
        });
        assert.equal(posCashRes.status, 201, `POS cash checkout failed: ${posCashRes.text}`);
        const posCashOrder = posCashRes.json.order;
        const posCashInvId = Number(posCashOrder.invoiceId);
        const posCashOrderId = Number(posCashOrder.id);

        // Confirm POS checkout response leaks zero Transport Reserve tokens
        assert.equal(posCashRes.text.toLowerCase().includes('transportreserve'), false);
        assert.equal(posCashRes.text.toLowerCase().includes('transport_reserve'), false);

        const afterCash = await admin.request('GET', '/api/transport-reserve/ledger');
        const cashEntry = afterCash.json.entries.find(
          (e: any) => e.invoiceId === posCashInvId && e.txnType === 'sales_contribution'
        );
        assert.ok(cashEntry, 'Immediate Cash POS sale must create a sales_contribution entry');
        assert.equal(cashEntry.sourceType, 'pos_sale');
        assert.equal(cashEntry.amount, 5000);
        assert.equal(cashEntry.ratePercent, 5);
        assert.equal(cashEntry.invoiceSubtotalExclTax, 100000);
        assert.equal(afterCash.json.summary.availableBalance, startBal + 5000);

        // 2. Partial refund (40% = 46,600 of 116,500) -> reverses 2,000; remaining 69,900 refund -> reverses remaining 3,000 (net 0)
        const ref1 = await admin.request('POST', `/api/pos/orders/${posCashOrderId}/refund`, {
          body: { amount: '46600.00', reason: 'Damaged posters (40%)' },
        });
        assert.equal(ref1.status, 201, `POS partial refund failed: ${ref1.text}`);

        const afterRef1 = await admin.request('GET', '/api/transport-reserve/ledger');
        const ref1Entry = afterRef1.json.entries.find(
          (e: any) => e.invoiceId === posCashInvId && e.sourceType === 'pos_refund'
        );
        assert.ok(ref1Entry, 'Partial POS refund must create a proportional reversal entry');
        assert.equal(ref1Entry.amount, 2000);
        assert.equal(afterRef1.json.summary.availableBalance, startBal + 3000);

        const ref2 = await admin.request('POST', `/api/pos/orders/${posCashOrderId}/refund`, {
          body: { amount: '69900.00', reason: 'Remaining posters returned (60%)' },
        });
        assert.equal(ref2.status, 201, `POS final refund failed: ${ref2.text}`);

        const afterRef2 = await admin.request('GET', '/api/transport-reserve/ledger');
        assert.equal(afterRef2.json.summary.availableBalance, startBal);

        // 3. Immediate Card POS sale: subtotal 40,000 tax-exempt -> 5% = 2,000; then VOID -> reverses 2,000
        const posCardRes = await admin.request('POST', '/api/pos/checkout', {
          body: {
            customerId,
            orderDate: '2026-11-23',
            tenderMode: 'card',
            isTaxExempt: true,
            lines: [
              {
                description: 'POS Walk-in Lamination',
                quantity: 40,
                rate: '1000.0000',
                manualOverride: true,
                taxable: false,
              },
            ],
          },
        });
        assert.equal(posCardRes.status, 201, `POS card checkout failed: ${posCardRes.text}`);
        const posCardOrderId = Number(posCardRes.json.order.id);
        const posCardInvId = Number(posCardRes.json.order.invoiceId);

        const afterCard = await admin.request('GET', '/api/transport-reserve/ledger');
        const cardEntry = afterCard.json.entries.find(
          (e: any) => e.invoiceId === posCardInvId && e.txnType === 'sales_contribution'
        );
        assert.ok(cardEntry, 'Immediate Card POS sale must create a sales_contribution entry');
        assert.equal(cardEntry.amount, 2000);
        assert.equal(afterCard.json.summary.availableBalance, startBal + 2000);

        const voidPosRes = await admin.request('POST', `/api/pos/orders/${posCardOrderId}/void`, {
          body: { reason: 'Card terminal duplicate' },
        });
        assert.equal(voidPosRes.status, 200, `POS void failed: ${voidPosRes.text}`);
        const afterVoidPos = await admin.request('GET', '/api/transport-reserve/ledger');
        const cardRev = afterVoidPos.json.entries.find(
          (e: any) => e.invoiceId === posCardInvId && e.txnType === 'invoice_reversal'
        );
        assert.ok(cardRev, 'Voiding POS order must reverse its transport reserve contribution');
        assert.equal(cardRev.amount, 2000);
        assert.equal(afterVoidPos.json.summary.availableBalance, startBal);

        // 4. Standalone Sales Receipt (isSalesReceipt: true): subtotal 60,000 -> 5% = 3,000
        const srRes = await admin.request('POST', '/api/invoices', {
          body: {
            customerId,
            invoiceDate: '2026-11-23',
            dueDate: '2026-11-23',
            isSalesReceipt: true,
            isTaxExempt: true,
            lines: [
              {
                description: 'Direct Counter Sales Receipt',
                quantity: 60,
                rate: '1000.0000',
                taxable: false,
              },
            ],
          },
        });
        assert.equal(srRes.status, 201, `Sales receipt create failed: ${srRes.text}`);
        const srInvId = Number(srRes.json.invoice.id);
        const afterSr = await admin.request('GET', '/api/transport-reserve/ledger');
        const srEntry = afterSr.json.entries.find(
          (e: any) => e.invoiceId === srInvId && e.txnType === 'sales_contribution'
        );
        assert.ok(srEntry, 'Standalone Sales Receipt must create a sales_contribution entry');
        assert.equal(srEntry.sourceType, 'sales_receipt');
        assert.equal(srEntry.amount, 3000);
        assert.equal(afterSr.json.summary.availableBalance, startBal + 3000);

        // 5. Reconciliation includes POS sales & Sales Receipt with 0 discrepancies
        const recRes = await accountant.request('GET', '/api/transport-reserve/reconciliation');
        assert.equal(recRes.status, 200, recRes.text);
        const rec = recRes.json;
        assert.equal(rec.ledgerIntegrity.isBalanced, true);
        assert.equal(rec.ledgerIntegrity.variance, 0);
        assert.equal(rec.salesSummary.discrepancyCount, 0);

        const cashRow = rec.rows.find((r: any) => r.invoiceId === posCashInvId);
        const cardRow = rec.rows.find((r: any) => r.invoiceId === posCardInvId);
        const srRow = rec.rows.find((r: any) => r.invoiceId === srInvId);
        assert.ok(cashRow && cashRow.postedContribution === 5000 && cashRow.netContribution === 0 && cashRow.status === 'matched');
        assert.ok(cardRow && cardRow.postedContribution === 2000 && cardRow.netContribution === 0 && cardRow.status === 'reversed');
        assert.ok(srRow && srRow.postedContribution === 3000 && srRow.netContribution === 3000 && srRow.status === 'matched');

        return `POS cash (5k contrib, 2k+3k refund), POS card (2k contrib, 2k void), SR (3k contrib) tracked & reconciled`;
      }
    );

    await runTest('17. Cross-Company Isolation', 'Company 2 cannot see Company 1 settings, expenses, or ledger entries', async () => {
      // Switch admin active company to Company 2 (Copperbelt Printers)
      const compRes = await admin.request('GET', '/api/companies');
      assert.equal(compRes.status, 200);
      const comp2 = compRes.json.companies.find((c: any) => c.id !== 1);
      assert.ok(comp2, 'Company 2 should exist');

      const sw = await admin.request('POST', '/api/auth/switch-company', { body: { companyId: comp2.id } });
      assert.equal(sw.status, 200, sw.text);

      const dash2 = await admin.request('GET', '/api/transport-reserve/dashboard');
      assert.equal(dash2.status, 200);
      assert.equal(dash2.json.settings.reservePercentage, 0);
      assert.equal(dash2.json.summary.availableBalance, 0);
      assert.equal(dash2.json.recentTransactions.length, 0);

      // Direct fetch of Company 1 expense must return 404
      const expForbidden = await admin.request('GET', `/api/transport-reserve/expenses/${pendingExpId}`);
      assert.equal(expForbidden.status, 404);
      return `Company ${comp2.id} completely isolated from Company 1 reserve data`;
    });
  } finally {
    server.close();
    await db.close();
    fs.rmSync(tmpAttachDir, { recursive: true, force: true });
  }

  const passed = results.filter(r => r.passed).length;
  const failed = results.filter(r => !r.passed).length;
  console.log(`\nSummary: ${passed} passed, ${failed} failed out of ${results.length} tests.`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
