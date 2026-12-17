import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import { runTenantTick } from '../../src/server/scheduler.ts';

/**
 * Regression coverage for the commercial-integrity gaps:
 * void-after-delivery block + stock invariant, credit-memo application
 * reversal, partial SO cancellation with credit/return, mixed-currency
 * historical exposure, allocation duplicate error, recurring
 * pause/resume(nextRunDate)/update/delete + scheduler run, quote line
 * taxability, customer duplicate-on-update, reconciliation + health endpoints.
 */

interface TestRecord { suite: string; name: string; passed: boolean; durationMs: number; details: string; }
const results: TestRecord[] = [];

async function runTest(suite: string, name: string, fn: () => Promise<string | void>) {
  const start = Date.now();
  try {
    const details = (await fn()) || 'OK';
    results.push({ suite, name, passed: true, durationMs: Date.now() - start, details });
    console.log(`  [PASS] (${Date.now() - start}ms) ${suite} :: ${name} — ${details}`);
  } catch (err: any) {
    results.push({ suite, name, passed: false, durationMs: Date.now() - start, details: err?.message || String(err) });
    console.error(`  [FAIL] (${Date.now() - start}ms) ${suite} :: ${name} — ${err?.message || err}`);
  }
}

class CookieHttpClient {
  public cookie = '';
  constructor(private baseUrl: string) {}
  async request(method: string, pathname: string, options: { body?: unknown; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(this.cookie ? { Cookie: this.cookie } : {}),
      ...(options.headers || {}),
    };
    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json };
  }
}

async function main() {
  console.log('=== Commercial Integrity Gaps Regression Suite ===\n');
  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-integrity-gaps-'));
  const testCfg = { ...loadServerConfig(), nodeEnv: 'test', isProduction: false, attachmentsDir: tmpAttachDir };
  const db: ServerDatabase = await createServerDatabase(testCfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const admin = new CookieHttpClient(`http://127.0.0.1:${addr.port}`);
  const COMPANY = 1;
  const stamp = Date.now();
  const today = new Date().toISOString().slice(0, 10);

  let customerId = 0;
  let stationeryId = 0;
  let cmInvoiceId = 0;
  let customer2Id = 0;

  const q = async <T = any>(sql: string, params: any[] = []): Promise<T[]> =>
    db.withCompanyDb(COMPANY, async (tx: any) => (await tx.query(sql, params)).rows as T[]);

  try {
    await runTest('Setup', 'Login + seed stock item + create customer', async () => {
      const login = await admin.request('POST', '/api/auth/login', { body: { identifier: 'admin', password: 'PrintingAdmin#2026' } });
      assert.equal(login.status, 200, login.text);
      const itemRows = await q<any>(
        `SELECT id, location FROM inventory_items WHERE company_id = $1 AND item_type = 'stationery' ORDER BY id ASC LIMIT 1`,
        [COMPANY]
      );
      assert.ok(itemRows.length > 0, 'Expected seeded stationery item');
      stationeryId = Number(itemRows[0].id);
      const loc = String(itemRows[0].location || 'Main');
      // Normalize stock ledger so the SUM(stock_balances) = on_hand invariant is meaningful.
      await q(
        `UPDATE inventory_items SET on_hand = 100, reserved_qty = 0 WHERE company_id = $1 AND id = $2`,
        [COMPANY, stationeryId]
      );
      await q(`DELETE FROM stock_balances WHERE company_id = $1 AND item_id = $2`, [COMPANY, stationeryId]);
      await q(
        `INSERT INTO stock_balances (company_id, item_id, variant_id, location, qty) VALUES ($1, $2, NULL, $3, 100)`,
        [COMPANY, stationeryId, loc]
      );

      const c = await admin.request('POST', '/api/customers', {
        body: {
          name: `Integrity Customer ${stamp}`,
          companyName: `Integrity Customer ${stamp} Ltd`,
          email: `integrity-${stamp}@example.com`,
          terms: 'Net 30',
          creditLimit: 100000000,
        },
      });
      assert.equal(c.status, 201, c.text);
      customerId = Number(c.json.customer.id);
      return `Customer ${customerId}, stationery item ${stationeryId} normalized to 100 on hand`;
    });

    await runTest('Quote taxability', 'Mixed taxable/exempt quote lines tax only taxable lines', async () => {
      const res = await admin.request('POST', '/api/quotes', {
        body: {
          customerId,
          title: 'Mixed Tax Quote',
          taxRate: 16,
          lines: [
            { description: 'Taxable line', quantity: 1, rate: 100, taxable: true },
            { description: 'Exempt line', quantity: 1, rate: 100, taxable: false },
          ],
        },
      });
      assert.equal(res.status, 201, res.text);
      const quoteId = Number(res.json.quote.id);
      const detail = await admin.request('GET', `/api/quotes/${quoteId}`);
      assert.equal(detail.status, 200, detail.text);
      const version = detail.json.quote?.versions?.[0] || detail.json.versions?.[0];
      assert.ok(version, 'Expected quote version in detail');
      assert.equal(Number(version.tax_amount), 16, `Expected tax 16 on taxable half only, got ${version.tax_amount}`);
      assert.equal(Number(version.total), 216);
      const exemptLine = (version.lines || []).find((l: any) => l.description === 'Exempt line');
      assert.ok(exemptLine, 'Expected exempt line in version');
      assert.equal(exemptLine.taxable, false, 'Exempt line must persist taxable=false');
      return 'Tax charged only on the taxable line (16 of 200)';
    });

    await runTest('Invoice defaults', 'GET /invoices/defaults returns server tax/currency defaults', async () => {
      const res = await admin.request('GET', `/api/invoices/defaults?customerId=${customerId}`);
      assert.equal(res.status, 200, res.text);
      const d = res.json.defaults;
      assert.ok(d, 'Expected defaults payload');
      assert.ok(typeof d.taxRate === 'number', 'taxRate must be numeric');
      assert.equal(d.taxRate, d.isTaxExempt ? 0 : d.companyDefaultTaxRate);
      assert.ok(/^[A-Z]{3}$/.test(String(d.currencyCode)), `currencyCode ${d.currencyCode}`);
      assert.equal(d.fxMissing, d.currencyCode === d.baseCurrency ? false : d.fxMissing);
      return `taxRate=${d.taxRate} currency=${d.currencyCode} exempt=${d.isTaxExempt}`;
    });

    await runTest('Credit memo reversal', 'Apply then reverse a credit application restores invoice + credit', async () => {
      const inv = await admin.request('POST', '/api/invoices', {
        body: {
          customerId,
          invoiceDate: today,
          taxRate: 16,
          lines: [{ description: 'Reversal test goods', quantity: 1, rate: 1000, taxable: true }],
        },
      });
      assert.equal(inv.status, 201, inv.text);
      cmInvoiceId = Number(inv.json.invoice.id);
      assert.equal(Number(inv.json.invoice.totalNum ?? inv.json.invoice.total), 1160);

      const cm = await admin.request('POST', '/api/credit-memos', {
        body: {
          customerId,
          creditDate: today,
          taxRate: 16,
          lines: [{ description: 'Allowance', quantity: 1, rate: 100, taxable: true }],
        },
      });
      assert.equal(cm.status, 201, cm.text);
      const cmId = Number(cm.json.creditMemo.id);

      const applied = await admin.request('POST', `/api/credit-memos/${cmId}/apply`, {
        body: { invoiceId: cmInvoiceId, amount: 116 },
      });
      assert.equal(applied.status, 200, applied.text);

      const afterApply = await admin.request('GET', `/api/invoices/${cmInvoiceId}`);
      assert.equal(Number(afterApply.json.invoice.balanceDue ?? afterApply.json.invoice.balance_due), 1044, 'Balance after apply must be 1044');

      const reversed = await admin.request('POST', `/api/credit-memos/${cmId}/reverse-application`, {
        body: { invoiceId: cmInvoiceId, amount: 116, reason: 'regression test reversal' },
      });
      assert.equal(reversed.status, 200, reversed.text);

      const afterReverse = await admin.request('GET', `/api/invoices/${cmInvoiceId}`);
      assert.equal(Number(afterReverse.json.invoice.balanceDue ?? afterReverse.json.invoice.balance_due), 1160, 'Balance must be restored to 1160');

      const ws = await admin.request('GET', `/api/credit-memos/${cmId}/workspace`);
      assert.equal(ws.status, 200, ws.text);
      const apps = ws.json.workspace?.applications || ws.json.applications || [];
      assert.ok(apps.length >= 1, 'Expected application rows in workspace');
      assert.equal(apps[0].status, 'reversed', `Expected reversed application, got ${apps[0].status}`);
      assert.equal(ws.json.workspace?.permissions?.canReverseApplication ?? ws.json.permissions?.canReverseApplication, false);
      return 'Application reversed; invoice balance and credit restored';
    });

    await runTest('Allocation duplicate', 'Duplicate payment allocation maps to ALLOCATION_ALREADY_EXISTS_FOR_INVOICE', async () => {
      const res = await admin.request('POST', '/api/payments', {
        body: {
          customerId,
          paymentDate: today,
          amount: 120,
          paymentMethod: 'Cash',
          allocations: [
            { invoiceId: cmInvoiceId, amount: 60 },
            { invoiceId: cmInvoiceId, amount: 60 },
          ],
        },
      });
      // In-payload duplicates are pre-validated (400 DUPLICATE_ALLOCATION);
      // the DB unique-constraint path maps to 409 ALLOCATION_ALREADY_EXISTS_FOR_INVOICE.
      assert.ok([400, 409].includes(res.status), `Expected 400/409 duplicate allocation, got ${res.status}: ${res.text}`);
      assert.ok(
        ['DUPLICATE_ALLOCATION', 'ALLOCATION_ALREADY_EXISTS_FOR_INVOICE'].includes(res.json.code),
        `Unexpected code ${res.json.code}`
      );
      return `Duplicate allocation rejected (${res.status} ${res.json.code})`;
    });

    await runTest('Customer uniqueness', 'Update to another customer email/phone/tax id is rejected', async () => {
      const c2 = await admin.request('POST', '/api/customers', {
        body: {
          name: `Second Integrity ${stamp}`,
          companyName: `Second Integrity ${stamp} Ltd`,
          email: `second-${stamp}@example.com`,
          terms: 'Net 30',
        },
      });
      assert.equal(c2.status, 201, c2.text);
      customer2Id = Number(c2.json.customer.id);
      const upd = await admin.request('PATCH', `/api/customers/${customer2Id}`, {
        body: { email: `integrity-${stamp}@example.com` },
      });
      assert.equal(upd.status, 409, `Expected 409 duplicate on update, got ${upd.status}: ${upd.text}`);
      assert.equal(upd.json.code, 'DUPLICATE_CUSTOMER');
      return 'Duplicate business key on update rejected';
    });

    await runTest('Reconciliation endpoints', 'Reconciliation GET + recalculate POST work', async () => {
      const rec = await admin.request('GET', `/api/customers/reconciliation?customerId=${customerId}`);
      assert.equal(rec.status, 200, rec.text);
      assert.ok(Array.isArray(rec.json.mismatches), 'Expected mismatches array');
      const recal = await admin.request('POST', `/api/customers/${customerId}/recalculate-balance`, { body: {} });
      assert.equal(recal.status, 200, recal.text);
      assert.ok(typeof recal.json.balance === 'string' || typeof recal.json.balance === 'number');
      return `Reconciliation returned ${rec.json.mismatches.length} mismatch(es); balance recalculated to ${recal.json.balance}`;
    });

    await runTest('Recurring lifecycle', 'Pause(reason)/resume(nextRunDate)/update/delete + scheduler tick generates', async () => {
      const created = await admin.request('POST', '/api/recurring-invoices', {
        body: {
          customerId,
          frequency: 'monthly',
          startDate: '2027-01-15',
          taxRate: 0,
          lines: [{ description: 'Monthly Retainer', quantity: 1, rate: 450, taxable: true }],
        },
      });
      assert.equal(created.status, 201, created.text);
      const recId = Number(created.json.recurringInvoice.id);
      assert.equal(Number(created.json.recurringInvoice.version), 1);

      const patched = await admin.request('PATCH', `/api/recurring-invoices/${recId}`, {
        body: { version: 1, frequency: 'monthly', nextDue: '2027-02-15', taxRate: 0 },
      });
      assert.equal(patched.status, 200, patched.text);
      assert.equal(Number(patched.json.recurringInvoice.version), 2);

      // Regression: pause previously passed reason as version -> VERSION_CONFLICT.
      const paused = await admin.request('POST', `/api/recurring-invoices/${recId}/pause`, {
        body: { version: 2, reason: 'pause regression' },
      });
      assert.equal(paused.status, 200, paused.text);
      assert.equal(paused.json.recurringInvoice.isPaused, true);

      // Regression: resume previously passed nextRunDate as version -> VERSION_CONFLICT.
      const resumed = await admin.request('POST', `/api/recurring-invoices/${recId}/resume`, {
        body: { version: 3, nextRunDate: '2027-03-15' },
      });
      assert.equal(resumed.status, 200, resumed.text);
      assert.equal(String(resumed.json.recurringInvoice.nextDue).slice(0, 10), '2027-03-15');
      assert.equal(resumed.json.recurringInvoice.isActive, true);

      // Scheduler: due schedule generates via runTenantTick under tenant lease.
      const due = await admin.request('POST', '/api/recurring-invoices', {
        body: {
          customerId,
          frequency: 'monthly',
          startDate: '2026-01-01',
          taxRate: 0,
          lines: [{ description: 'Scheduler Retainer', quantity: 1, rate: 100, taxable: true }],
        },
      });
      assert.equal(due.status, 201, due.text);
      const tick = await runTenantTick(db, COMPANY, new Date('2026-01-02T00:00:00.000Z'));
      assert.ok(tick.recurring, 'Tenant tick must report recurring summary');
      assert.ok((tick.recurring!.generatedCount ?? 0) >= 1, `Expected scheduler to generate >=1 invoice, got ${JSON.stringify(tick.recurring)}`);

      const deleted = await admin.request('DELETE', `/api/recurring-invoices/${recId}`);
      assert.equal(deleted.status, 200, deleted.text);
      const list = await admin.request('GET', '/api/recurring-invoices');
      assert.equal(list.status, 200, list.text);
      assert.ok(!(list.json.recurringInvoices || []).some((r: any) => Number(r.id) === recId), 'Deleted schedule must be gone');
      return 'Pause/resume-with-date/update/delete + scheduler generation verified';
    });

    const makeStockSalesOrder = async (label: string, qty: number, rate: number, completeDelivery: boolean, extraBody: Record<string, unknown> = {}) => {
      const estId = await db.withCompanyDb(COMPANY, async (tx: any) => {
        const est = await tx.query(
          `INSERT INTO estimates (company_id, estimate_number, customer_id, estimate_date, status, subtotal, tax_rate, tax_amount, total, total_cost)
           VALUES ($1, $2, $3, CURRENT_DATE, 'accepted', $4, 0, 0, $4, 0) RETURNING id`,
          [COMPANY, `EST-GAP-${label}-${stamp}`, customerId, qty * rate]
        );
        const id = Number(est.rows[0].id);
        await tx.query(
          `INSERT INTO estimate_lines (company_id, estimate_id, line_order, item_id, description, quantity, unit_cost, rate, amount, taxable)
           VALUES ($1, $2, 1, $3, $4, $5, 0, $6, $7, false)`,
          [COMPANY, id, stationeryId, `${label} stock line`, qty, rate, qty * rate]
        );
        return id;
      });
      const conv = await admin.request('POST', `/api/estimates/${estId}/convert-to-sales-order`, { body: {} });
      assert.equal(conv.status, 201, conv.text);
      const soId = Number(conv.json.salesOrder.id);
      const comp = await admin.request('POST', `/api/sales-orders/${soId}/complete-and-invoice`, {
        body: {
          invoiceDate: today,
          completeDelivery,
          ...extraBody,
          idempotencyKey: `gap-${label}-${stamp}`,
        },
      });
      assert.equal(comp.status, 201, comp.text);
      return { soId, invoiceId: Number(comp.json.invoice.id), deliveryNote: comp.json.deliveryNote };
    };

    await runTest('Void after delivery', 'Voiding a delivered invoice is blocked; stock invariant holds', async () => {
      const { invoiceId, deliveryNote } = await makeStockSalesOrder('delivered', 2, 100, true);
      assert.ok(deliveryNote, 'Expected delivery note from complete-and-invoice');
      assert.equal(String(deliveryNote.status).toLowerCase(), 'delivered', `Expected delivered DN, got ${deliveryNote.status}`);
      const voidRes = await admin.request('POST', `/api/invoices/${invoiceId}/void`, { body: { reason: 'gap test' } });
      assert.equal(voidRes.status, 409, `Expected 409 void block, got ${voidRes.status}: ${voidRes.text}`);
      assert.equal(voidRes.json.code, 'INVOICE_HAS_DELIVERIES');
      const drift = await q<any>(
        `SELECT ii.on_hand::text AS on_hand, COALESCE(SUM(sb.qty),0)::text AS balance_sum
           FROM inventory_items ii LEFT JOIN stock_balances sb ON sb.company_id = ii.company_id AND sb.item_id = ii.id
          WHERE ii.company_id = $1 AND ii.id = $2 GROUP BY ii.on_hand`,
        [COMPANY, stationeryId]
      );
      assert.equal(Number(drift[0].on_hand), Number(drift[0].balance_sum), `Stock drift: on_hand=${drift[0].on_hand} balances=${drift[0].balance_sum}`);
      return 'Void blocked with INVOICE_HAS_DELIVERIES; SUM(stock_balances) = on_hand';
    });

    await runTest('SO cancel with credit', 'Plain cancel blocked after invoicing; cancel-with-credit issues CM and cancels', async () => {
      const { soId } = await makeStockSalesOrder('cancelcredit', 3, 100, false);
      const plain = await admin.request('POST', `/api/sales-orders/${soId}/cancel`, { body: { reason: 'gap test' } });
      assert.equal(plain.status, 409, `Expected plain cancel 409, got ${plain.status}: ${plain.text}`);

      const withCredit = await admin.request('POST', `/api/sales-orders/${soId}/cancel-with-credit`, {
        body: { reason: 'gap test cancel', restockReturnedGoods: true },
      });
      assert.equal(withCredit.status, 200, withCredit.text);
      assert.equal(withCredit.json.salesOrder.status, 'cancelled');
      assert.ok(Array.isArray(withCredit.json.creditMemos) && withCredit.json.creditMemos.length >= 1, 'Expected >=1 credit memo issued');

      const so = await admin.request('GET', `/api/sales-orders/${soId}`);
      assert.equal(so.status, 200, so.text);
      assert.equal(String(so.json.salesOrder.status), 'cancelled');
      return `Plain cancel blocked; cancel-with-credit issued ${withCredit.json.creditMemos.length} memo(s)`;
    });

    await runTest('Void stock invariant', 'Direct stock invoice void restores on_hand and location balances', async () => {
      const before = await q<any>(`SELECT on_hand::text AS on_hand FROM inventory_items WHERE company_id = $1 AND id = $2`, [COMPANY, stationeryId]);
      const inv = await admin.request('POST', '/api/invoices', {
        body: {
          customerId,
          invoiceDate: today,
          taxRate: 0,
          lines: [{ itemId: stationeryId, description: 'Invariant stock sale', quantity: 3, rate: 50, taxable: false }],
        },
      });
      assert.equal(inv.status, 201, inv.text);
      const invId = Number(inv.json.invoice.id);
      const during = await q<any>(
        `SELECT ii.on_hand::text AS on_hand, COALESCE(SUM(sb.qty),0)::text AS balance_sum
           FROM inventory_items ii LEFT JOIN stock_balances sb ON sb.company_id = ii.company_id AND sb.item_id = ii.id
          WHERE ii.company_id = $1 AND ii.id = $2 GROUP BY ii.on_hand`,
        [COMPANY, stationeryId]
      );
      assert.equal(Number(during[0].on_hand), Number(during[0].balance_sum), 'Invariant must hold after sale');
      const voidRes = await admin.request('POST', `/api/invoices/${invId}/void`, { body: { reason: 'invariant test' } });
      assert.equal(voidRes.status, 200, voidRes.text);
      const after = await q<any>(`SELECT on_hand::text AS on_hand FROM inventory_items WHERE company_id = $1 AND id = $2`, [COMPANY, stationeryId]);
      assert.equal(Number(after[0].on_hand), Number(before[0].on_hand), 'Void must restore on_hand');
      const drift = await q<any>(
        `SELECT ii.on_hand::text AS on_hand, COALESCE(SUM(sb.qty),0)::text AS balance_sum
           FROM inventory_items ii LEFT JOIN stock_balances sb ON sb.company_id = ii.company_id AND sb.item_id = ii.id
          WHERE ii.company_id = $1 AND ii.id = $2 GROUP BY ii.on_hand`,
        [COMPANY, stationeryId]
      );
      assert.equal(Number(drift[0].on_hand), Number(drift[0].balance_sum), 'Invariant must hold after void');
      return 'on_hand and SUM(stock_balances) restored after void';
    });

    await runTest('Mixed-currency exposure', 'Reporting exposure converts per-document at historical FX', async () => {
      const fxCustomer = await admin.request('POST', '/api/customers', {
        body: {
          name: `FX Customer ${stamp}`,
          companyName: `FX Customer ${stamp} Ltd`,
          email: `fx-${stamp}@example.com`,
          terms: 'Net 30',
          creditLimit: 100000000,
          currencyCode: 'USD',
        },
      });
      assert.equal(fxCustomer.status, 201, fxCustomer.text);
      const fxCustId = Number(fxCustomer.json.customer.id);
      await q(
        `INSERT INTO exchange_rates (company_id, from_currency, to_currency, rate_date, rate) VALUES
           ($1, 'EUR', 'MWK', '2026-01-01', 1900.000000),
           ($1, 'USD', 'MWK', '2026-01-01', 1700.000000),
           ($1, 'USD', 'MWK', '2026-12-01', 2000.000000)
         ON CONFLICT DO NOTHING`,
        [COMPANY]
      );
      const inv = await admin.request('POST', '/api/invoices', {
        body: {
          customerId: fxCustId,
          invoiceDate: '2026-01-15',
          taxRate: 0,
          currencyCode: 'EUR',
          exchangeRate: 1900,
          lines: [{ description: 'EUR goods', quantity: 1, rate: 100, taxable: true }],
        },
      });
      assert.equal(inv.status, 201, inv.text);
      // Second document in the reporting currency itself (USD 50 @ 1700 snapshot).
      const inv2 = await admin.request('POST', '/api/invoices', {
        body: {
          customerId: fxCustId,
          invoiceDate: '2026-01-16',
          taxRate: 0,
          currencyCode: 'USD',
          exchangeRate: 1700,
          lines: [{ description: 'USD goods', quantity: 1, rate: 50, taxable: true }],
        },
      });
      assert.equal(inv2.status, 201, inv2.text);
      const profile = await admin.request('GET', `/api/customers/${fxCustId}/credit-profile`);
      assert.equal(profile.status, 200, profile.text);
      const p = profile.json.profile || profile.json;
      assert.equal(p.reportingRateMode, 'historical', `Expected historical reporting mode, got ${p.reportingRateMode}`);
      // EUR 100 @ Jan snapshot 1900 -> MWK 190,000; reporting USD at Jan rate 1700 -> 111.7647 USD.
      // At today's (Dec) USD rate it would be 95 — historical must differ. Plus USD 50 doc = 161.7647.
      const reportingOpen = Number(p.reportingOpenInvoiceBalance);
      assert.ok(Math.abs(reportingOpen - 161.7647) < 0.01, `Expected historical reporting ~161.7647, got ${reportingOpen}`);
      assert.equal(p.mixedCurrenciesDetected, true);
      return `Historical reporting open balance USD ${reportingOpen} (Jan rates), mixed=true`;
    });

    await runTest('SO complete-and-invoice discount', 'Header discount + other charges flow into the generated invoice and workspace', async () => {
      const { invoiceId } = await makeStockSalesOrder('sodiscount', 2, 100, false, {
        discountType: 'amount',
        discountValue: '25',
        otherCharges: '5',
      });
      const invRes = await admin.request('GET', `/api/invoices/${invoiceId}`);
      assert.equal(invRes.status, 200, invRes.text);
      const inv = invRes.json.invoice;
      assert.equal(Number(inv.discountAmount), 25, `Expected discount 25, got ${inv.discountAmount}`);
      assert.equal(Number(inv.total), 180, `Expected total 200-25+5=180, got ${inv.total}`);
      const ws = await admin.request('GET', `/api/invoices/${invoiceId}/workspace`);
      assert.equal(ws.status, 200, ws.text);
      const totals = ws.json.workspace?.totals;
      assert.ok(totals, 'Expected workspace totals');
      assert.equal(Number(totals.discounts), 25, `Workspace discounts must be 25, got ${totals.discounts}`);
      assert.equal(Number(totals.additionalCharges), 5);
      assert.equal(Number(totals.total), 180);
      // PDF preview data (what PrimeDocument renders) must carry the discount too.
      const preview = await admin.request('GET', `/api/documents/preview/invoice/${invoiceId}`);
      assert.equal(preview.status, 200, preview.text);
      const pTotals = preview.json.preview?.totals;
      assert.ok(pTotals, 'Expected preview totals');
      assert.equal(Number(pTotals.discount), 25, `Preview discount must be 25, got ${pTotals.discount}`);
      assert.equal(Number(pTotals.otherCharges), 5);
      assert.equal(Number(pTotals.total), 180);
      return 'SO invoice carries discount 25 + other charges 5 (total 180) in API, workspace breakdown, and PDF preview';
    });

    await runTest('Approval discount binding', 'Approved invoice retry must keep discount; edited retry is rejected', async () => {
      const accountant = new CookieHttpClient(`http://127.0.0.1:${addr.port}`);
      const acctLogin = await accountant.request('POST', '/api/auth/login', { body: { identifier: 'accountant', password: 'PrintingAdmin#2026' } });
      assert.equal(acctLogin.status, 200, acctLogin.text);

      const policy = await admin.request('PUT', '/api/approvals/policies', {
        body: { actionType: 'invoice', thresholdAmount: 100, isEnabled: true },
      });
      assert.equal(policy.status, 200, policy.text);

      const discountedBody = {
        customerId,
        invoiceDate: today,
        taxRate: 0,
        discountType: 'amount',
        discountValue: '12',
        lines: [
          { description: 'Approval discount lines A', quantity: 10, rate: 32, taxable: true },
          { description: 'Approval discount lines B', quantity: 1, rate: 14, taxable: true },
        ],
        idempotencyKey: `gap-approval-disc-${stamp}`,
      };
      const first = await admin.request('POST', '/api/invoices', { body: discountedBody });
      assert.equal(first.status, 202, `Expected approval-required 202, got ${first.status}: ${first.text}`);
      assert.equal(first.json.approvalRequired, true);
      const approvalId = Number(first.json.approvalRequest.id);
      assert.ok(approvalId > 0, 'Expected approval request id');

      const approve = await accountant.request('POST', `/api/approvals/${approvalId}/approve`, { body: { note: 'approved for gap test' } });
      assert.equal(approve.status, 200, approve.text);

      // Retry exactly as approved (same payload + approvalRequestId): discount survives.
      const retry = await admin.request('POST', '/api/invoices', { body: { ...discountedBody, approvalRequestId: approvalId } });
      assert.equal(retry.status, 201, retry.text);
      assert.equal(Number(retry.json.invoice.total), 322, `Expected discounted total 322, got ${retry.json.invoice.total}`);
      assert.equal(Number(retry.json.invoice.discountAmount), 12);

      // Negative: approve a second discounted invoice, then retry WITHOUT the
      // discount — the gate must reject the edited payload instead of posting 334.
      const secondBody = { ...discountedBody, idempotencyKey: `gap-approval-disc2-${stamp}` };
      const first2 = await admin.request('POST', '/api/invoices', { body: secondBody });
      assert.equal(first2.status, 202, first2.text);
      const approvalId2 = Number(first2.json.approvalRequest.id);
      const approve2 = await accountant.request('POST', `/api/approvals/${approvalId2}/approve`, { body: { note: 'approved for gap test 2' } });
      assert.equal(approve2.status, 200, approve2.text);
      const { discountType: _dt, discountValue: _dv, ...strippedBody } = secondBody as any;
      const tampered = await admin.request('POST', '/api/invoices', { body: { ...strippedBody, approvalRequestId: approvalId2 } });
      assert.equal(tampered.status, 409, `Expected payload-mismatch 409, got ${tampered.status}: ${tampered.text}`);
      assert.equal(tampered.json.code, 'APPROVAL_PAYLOAD_MISMATCH');

      const disable = await admin.request('PUT', '/api/approvals/policies', {
        body: { actionType: 'invoice', thresholdAmount: 100, isEnabled: false },
      });
      assert.equal(disable.status, 200, disable.text);
      return 'Approved discount preserved on retry; edited retry rejected with APPROVAL_PAYLOAD_MISMATCH';
    });

    await runTest('Commercial health', 'GET /commercial-health returns named operational checks', async () => {
      const res = await admin.request('GET', '/api/commercial-health');
      assert.equal(res.status, 200, res.text);
      const names = (res.json.health?.checks || []).map((c: any) => c.name);
      for (const expected of ['stockBalanceDrift', 'customerBalanceVariance', 'partiallyAppliedCreditMemos', 'cancelledSalesOrdersWithActiveInvoices', 'overdueSentInvoices', 'recurringRunFailuresSkips30d']) {
        assert.ok(names.includes(expected), `Missing health check ${expected}; got ${names.join(',')}`);
      }
      return `Health checks present: ${names.join(', ')}`;
    });
  } finally {
    server.close();
  }

  const passed = results.filter(r => r.passed).length;
  const failed = results.length - passed;
  console.log(`\n=== Summary: ${passed}/${results.length} passed, ${failed} failed ===`);
  for (const r of results.filter(r => !r.passed)) console.log(`  FAILED: ${r.suite} :: ${r.name} — ${r.details}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(err => {
  console.error('Fatal harness error:', err);
  process.exit(1);
});
