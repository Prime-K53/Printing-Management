import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

async function main() {
  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-customer-rename-'));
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
  let cookie = '';

  async function request(method: string, pathname: string, body?: unknown, extraHeaders?: Record<string, string>) {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(extraHeaders || {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, json, text };
  }

  try {
    assert.equal(
      (await request('POST', '/api/auth/login', { identifier: 'admin', password: 'PrintingAdmin#2026' }))
        .status,
      200
    );

    const inventory = await request('GET', '/api/inventory');
    assert.equal(inventory.status, 200);
    const items: any[] = inventory.json.items || [];
    const stationeryItem = items.find((i: any) => i.item_type === 'stationery');
    const paperItem = items.find((i: any) => i.item_type === 'raw_material' && /paper|a4|reem/i.test(i.name || ''))
      || items.find((i: any) => i.item_type === 'raw_material');
    const tonerItem = items.find((i: any) => i.item_type === 'raw_material' && i.id !== paperItem?.id) || paperItem;
    assert.ok(stationeryItem, 'expected seeded stationery item');
    assert.ok(paperItem && tonerItem, 'expected seeded raw material items');

    // Create initial Customer A and an unrelated second customer for duplicate check
    const createdA = await request('POST', '/api/customers', {
      companyName: 'Customer A',
      name: 'Customer A',
      email: 'a@example.test',
      terms: 'Net 30',
      creditLimit: 50000,
    });
    assert.equal(createdA.status, 201, createdA.text);
    const customerId = Number(createdA.json.customer.id);

    const createdOther = await request('POST', '/api/customers', {
      companyName: 'Other Customer Ltd',
      name: 'Other Customer Ltd',
      email: 'other@example.test',
    });
    assert.equal(createdOther.status, 201, createdOther.text);

    // Record several historical transactions under Customer A:
    // 1. Standard Invoice
    const invRes = await request('POST', '/api/invoices', {
      customerId,
      invoiceDate: '2026-11-05',
      dueDate: '2026-12-05',
      taxRate: 0,
      lines: [{ itemId: stationeryItem.id, description: 'Initial Invoice Item', quantity: 2, rate: 100, taxable: false }],
    });
    assert.equal(invRes.status, 201, invRes.text);
    const invoiceId = Number(invRes.json.invoice.id);

    // 2. Sales Receipt
    const srRes = await request('POST', '/api/invoices', {
      customerId,
      isSalesReceipt: true,
      invoiceDate: '2026-11-06',
      dueDate: '2026-11-06',
      taxRate: 0,
      lines: [{ itemId: stationeryItem.id, description: 'Initial Sales Receipt Item', quantity: 1, rate: 50, taxable: false }],
    });
    assert.equal(srRes.status, 201, srRes.text);
    const salesReceiptId = Number(srRes.json.invoice.id);

    // 3. Customer Payment
    const payRes = await request('POST', '/api/payments', {
      customerId,
      paymentDate: '2026-11-07',
      amount: 120,
      paymentMethod: 'Cash',
    });
    assert.equal(payRes.status, 201, payRes.text);
    const paymentId = Number(payRes.json.payment.id);

    // 4. Quote
    const quoteRes = await request('POST', '/api/quotes', {
      customerId,
      title: 'Flyers Quote A',
      lines: [{ itemId: stationeryItem.id, description: 'Quoted item', quantity: 5, rate: 25 }],
    });
    assert.equal(quoteRes.status, 201, quoteRes.text);
    const quoteId = Number(quoteRes.json.quote.id);

    // 5. Quick-print job
    const qpRes = await request('POST', '/api/printing/quick-jobs', {
      jobType: 'quick_photocopy',
      customerId,
      customerName: 'Customer A',
      rawPaperItemId: paperItem.id,
      rawTonerItemId: tonerItem.id,
      title: 'Job Under A',
      pages: 2,
      copies: 1,
      printSide: 'Single-Sided',
      manualSellingPrice: 40,
      jobDate: '2026-11-08',
    });
    assert.equal(qpRes.status, 201, qpRes.text);
    const printingJobId = Number(qpRes.json.job.id);

    // 6. POS sale with named customer matching Customer A (must NOT create a duplicate customer)
    const posRes = await request('POST', '/api/pos/checkout', {
      customerId,
      orderDate: '2026-11-09',
      tenderMode: 'cash',
      amountTendered: 100,
      lines: [{ itemId: stationeryItem.id, description: 'POS Desk Item', quantity: 1, rate: 75 }],
    });
    assert.equal(posRes.status, 201, posRes.text);

    // Verify customer count before rename
    const beforeCustomersRes = await request('GET', '/api/customers');
    assert.equal(beforeCustomersRes.status, 200);
    const customerCountBefore = beforeCustomersRes.json.customers.length;

    // Duplicate-name rename must fail with 409
    const dupRenameRes = await request('PATCH', `/api/customers/${customerId}`, {
      companyName: 'Other Customer Ltd',
      name: 'Other Customer Ltd',
    });
    assert.equal(dupRenameRes.status, 409, dupRenameRes.text);
    assert.equal(dupRenameRes.json.code, 'DUPLICATE_CUSTOMER');

    // Now rename Customer A -> Customer B
    const renameRes = await request('PATCH', `/api/customers/${customerId}`, {
      companyName: 'Customer B',
      name: 'Customer B',
    });
    assert.equal(renameRes.status, 200, renameRes.text);
    assert.equal(renameRes.json.customer.companyName, 'Customer B');
    assert.equal(renameRes.json.customer.name, 'Customer B');

    // Assert NO duplicate customer was created and Customer A no longer appears anywhere
    const afterCustomersRes = await request('GET', '/api/customers');
    assert.equal(afterCustomersRes.status, 200);
    assert.equal(afterCustomersRes.json.customers.length, customerCountBefore);
    assert.equal(
      afterCustomersRes.json.customers.filter((c: any) => c.companyName === 'Customer A' || c.name === 'Customer A').length,
      0
    );
    const renamedCust = afterCustomersRes.json.customers.find((c: any) => c.id === customerId);
    assert.equal(renamedCust?.companyName, 'Customer B');
    assert.equal(renamedCust?.name, 'Customer B');

    // Check previous invoices & sales receipt
    const invoicesRes = await request('GET', `/api/invoices?customerId=${customerId}`);
    assert.equal(invoicesRes.status, 200);
    const invRow = invoicesRes.json.invoices.find((i: any) => i.id === invoiceId);
    const srRow = invoicesRes.json.invoices.find((i: any) => i.id === salesReceiptId);
    assert.equal(invRow?.customerName, 'Customer B');
    assert.equal(srRow?.customerName, 'Customer B');

    // Check previous payment
    const paymentsRes = await request('GET', '/api/payments');
    assert.equal(paymentsRes.status, 200);
    const payRow = paymentsRes.json.payments.find((p: any) => p.id === paymentId);
    assert.equal(payRow?.customerName, 'Customer B');

    // Check previous quote
    const quotesRes = await request('GET', '/api/quotes');
    assert.equal(quotesRes.status, 200);
    const quoteRow = quotesRes.json.quotes.find((q: any) => Number(q.id) === quoteId);
    assert.equal(quoteRow?.customer_name, 'Customer B');
    const quoteDetailRes = await request('GET', `/api/quotes/${quoteId}`);
    assert.equal(quoteDetailRes.status, 200);
    assert.equal(quoteDetailRes.json.quote?.customer?.name, 'Customer B');

    // Check previous printing & quick-print jobs
    const jobsRes = await request('GET', '/api/printing/jobs');
    assert.equal(jobsRes.status, 200);
    const jobRow = jobsRes.json.jobs.find((j: any) => j.id === printingJobId);
    assert.equal(jobRow?.customerName, 'Customer B');

    const quickJobsRes = await request('GET', '/api/printing/quick-jobs');
    assert.equal(quickJobsRes.status, 200);
    const quickJobRow = quickJobsRes.json.jobs.find((j: any) => Number(j.id) === printingJobId);
    assert.equal(quickJobRow?.customer_name, 'Customer B');

    // Check bank register / transactions payees for customer receipts/POS sales
    const bankTxnsRes = await request('GET', '/api/banking/transactions');
    assert.equal(bankTxnsRes.status, 200);
    const custBankTxns = (bankTxnsRes.json.transactions || []).filter((t: any) => Number(t.customerId) === customerId);
    assert.ok(custBankTxns.length > 0, 'expected customer-linked bank transactions');
    for (const bt of custBankTxns) {
      assert.equal(bt.payee, 'Customer B', `bank transaction ${bt.id} should reflect Customer B`);
    }

    // Check Document Center list & previews
    const docsRes = await request('GET', '/api/documents');
    assert.equal(docsRes.status, 200);
    const docsList: any[] = docsRes.json.documents || [];
    const checkedDocs = [
      docsList.find(d => d.kind === 'invoice' && d.id === invoiceId),
      docsList.find(d => d.kind === 'sales_receipt' && d.id === salesReceiptId),
      docsList.find(d => d.kind === 'payment_receipt' && d.id === paymentId),
      docsList.find(d => d.kind === 'quote' && d.id === quoteId),
      docsList.find(d => d.kind === 'printing_job' && d.id === printingJobId),
    ];
    for (const doc of checkedDocs) {
      assert.ok(doc, 'expected document in /api/documents');
      assert.equal(doc.counterpartyName, 'Customer B', `doc ${doc.kind}:${doc.id} must show Customer B`);
    }

    const invPreview = await request('GET', `/api/documents/preview/invoice/${invoiceId}`);
    assert.equal(invPreview.status, 200);
    assert.equal(invPreview.json.preview.counterparty.name, 'Customer B');

    const jobPreview = await request('GET', `/api/documents/preview/printing_job/${printingJobId}`);
    assert.equal(jobPreview.status, 200);
    assert.equal(jobPreview.json.preview.counterparty.name, 'Customer B');

    // Check customer statement
    const stmtRes = await request('GET', `/api/customers/${customerId}/statement?periodStart=2026-11-01&periodEnd=2026-11-30`);
    assert.equal(stmtRes.status, 200);
    assert.equal(stmtRes.json.statement.customerName, 'Customer B');

    // Also verify single-field rename `{ name: 'Customer C' }` on a single-named customer keeps companyName in sync
    const renameSingleFieldRes = await request('PATCH', `/api/customers/${customerId}`, {
      name: 'Customer C',
    });
    assert.equal(renameSingleFieldRes.status, 200, renameSingleFieldRes.text);
    assert.equal(renameSingleFieldRes.json.customer.companyName, 'Customer C');
    assert.equal(renameSingleFieldRes.json.customer.name, 'Customer C');

    const invoicesAfterC = await request('GET', `/api/invoices?customerId=${customerId}`);
    assert.equal(invoicesAfterC.json.invoices.find((i: any) => i.id === invoiceId)?.customerName, 'Customer C');

    console.log('Customer rename propagation verification: PASS');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(tmpAttachDir, { recursive: true, force: true });
    await db.close();
  }
}

main().catch(err => {
  console.error('Customer rename propagation verification: FAIL');
  console.error(err);
  process.exit(1);
});
