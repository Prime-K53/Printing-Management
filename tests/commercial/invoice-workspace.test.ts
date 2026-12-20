import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-invws-'));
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
    try { json = JSON.parse(text); } catch { json = null; }
    const sc = res.headers.get('set-cookie');
    const c = sc ? sc.split(';')[0] : cookie;
    return { status: res.status, json, cookie: c || cookie || '' };
  }

  const login = await req('POST', '/api/auth/login', { identifier: 'admin', password: 'PrintingAdmin#2026' });
  assert.equal(login.status, 200);
  const cookie = login.cookie;

  const custRes = await req('POST', '/api/customers', {
    name: 'Workspace Test Corporate Client',
    companyName: 'Workspace Test Corporate Client',
    customerType: 'corporate',
  }, cookie);
  assert.equal(custRes.status, 201, JSON.stringify(custRes.json));
  const custId = custRes.json.customer.id;
  assert.ok(custId);

  const inv = await req('POST', '/api/invoices', { customerId: custId, taxRate: 0, lines: [{ description: 'Line', quantity: 2, rate: 50, taxable: false }] }, cookie);
  assert.equal(inv.status, 201);
  const invId = inv.json.invoice.id;

  const ws = await req('GET', `/api/invoices/${invId}/workspace?includeCosts=true&includeProduction=true&includeAudit=true&includeDelivery=true`, undefined, cookie);
  assert.equal(ws.status, 200);
  assert.ok(ws.json.workspace);
  assert.equal(ws.json.workspace.invoice.id, invId);
  assert.ok(ws.json.workspace.invoice.customerName && ws.json.workspace.invoice.customerName.length > 0, 'customerName must be populated');
  assert.equal(ws.json.workspace.customer.name, ws.json.workspace.invoice.customerName);
  assert.equal(ws.json.workspace.totals.subtotal, '100.0000');
  assert.equal(ws.json.workspace.totals.discounts, '0.0000');
  assert.equal(ws.json.workspace.totals.tax, '0.0000');
  assert.equal(ws.json.workspace.totals.additionalCharges, '0.0000');
  assert.equal(ws.json.workspace.totals.total, '100.0000');
  assert.equal(ws.json.workspace.totals.outstandingBalance, '100.0000');
  assert.equal(ws.json.workspace.invoice.paymentStatus, 'unpaid');
  assert.equal(ws.json.workspace.invoice.deliveryStatus, 'none');
  assert.equal(ws.json.workspace.permissions.costDetailsIncluded, true);
  assert.equal(ws.json.workspace.lines.length, 1);
  assert.ok(Array.isArray(ws.json.workspace.payments));

  // Partial payment #1 (40.00) and #2 (60.00) — verify exact balances, traceability, and independent delivery status
  const p1 = await req('POST', '/api/payments', {
    customerId: custId,
    amount: 40,
    paymentMethod: 'Cash',
    allocations: [{ invoiceId: invId, amount: 40 }],
  }, cookie);
  assert.equal(p1.status, 201);

  const wsPartial = await req('GET', `/api/invoices/${invId}/workspace`, undefined, cookie);
  assert.equal(wsPartial.status, 200);
  assert.equal(wsPartial.json.workspace.invoice.paymentStatus, 'partial');
  assert.equal(wsPartial.json.workspace.totals.postedPayments, '40.0000');
  assert.equal(wsPartial.json.workspace.totals.outstandingBalance, '60.0000');
  assert.equal(wsPartial.json.workspace.payments.length, 1);
  assert.ok(wsPartial.json.workspace.payments[0].receiptNumber);
  assert.equal(wsPartial.json.workspace.invoice.deliveryStatus, 'none', 'payment must not alter delivery status');

  const p2 = await req('POST', '/api/payments', {
    customerId: custId,
    amount: 60,
    paymentMethod: 'Bank Transfer',
    allocations: [{ invoiceId: invId, amount: 60 }],
  }, cookie);
  assert.equal(p2.status, 201);

  const wsPaid = await req('GET', `/api/invoices/${invId}/workspace`, undefined, cookie);
  assert.equal(wsPaid.status, 200);
  assert.equal(wsPaid.json.workspace.invoice.paymentStatus, 'paid');
  assert.equal(wsPaid.json.workspace.totals.postedPayments, '100.0000');
  assert.equal(wsPaid.json.workspace.totals.outstandingBalance, '0.0000');
  assert.equal(wsPaid.json.workspace.payments.length, 2);
  assert.equal(wsPaid.json.workspace.invoice.deliveryStatus, 'none', 'full payment must not alter delivery status');

  // Overdue invoice flag calculation
  const overdueInv = await req('POST', '/api/invoices', {
    customerId: custId,
    invoiceDate: '2025-01-01',
    dueDate: '2025-01-15',
    taxRate: 0,
    lines: [{ description: 'Overdue Line', quantity: 1, rate: 25, taxable: false }],
  }, cookie);
  assert.equal(overdueInv.status, 201);
  const wsOverdue = await req('GET', `/api/invoices/${overdueInv.json.invoice.id}/workspace`, undefined, cookie);
  assert.equal(wsOverdue.status, 200);
  assert.equal(wsOverdue.json.workspace.invoice.isOverdue, true);
  assert.ok(wsOverdue.json.workspace.invoice.daysOverdue > 0);

  // Authoritative document preview
  const preview = await req('GET', `/api/documents/preview/invoice/${invId}`, undefined, cookie);
  assert.equal(preview.status, 200);

  // 404 for unknown
  const notFound = await req('GET', '/api/invoices/999999/workspace', undefined, cookie);
  assert.equal(notFound.status, 404);

  // Cross-tenant isolation (switch to second seeded company if available)
  const companies = Array.isArray(login.json?.companies) ? login.json.companies : [];
  const activeCompanyId = Number(login.json?.activeCompany?.id ?? login.json?.companyId ?? 0);
  const otherCompany = companies.find((c: any) => Number(c.id) !== activeCompanyId);
  if (otherCompany) {
    const sw = await req('POST', '/api/auth/switch-company', { companyId: otherCompany.id }, cookie);
    assert.equal(sw.status, 200);
    const cross = await req('GET', `/api/invoices/${invId}/workspace`, undefined, sw.cookie);
    assert.equal(cross.status, 404);
  }

  server.close();
  console.log('invoice-workspace: OK');
}

main().catch(err => { console.error(err); process.exit(1); });
